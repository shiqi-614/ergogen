// Curved layouts: points.zones.<zone>.curve bends a zone's flat layout into 3D, as Dactyl-type keyboards are. The
// layout itself stays flat (outlines and pcbs go on using it): every key of a curved zone gets meta.fold, a rigid 4x4
// transform that takes the flat key to its place in 3D, the top of its plate being the flat layout's z = 0. A point
// (x, y, z) of the flat layout near the key goes to fold · (x, y, z, 1); a key's own 3D frame is fold · its flat frame.
//
//   curve:
//     home: row2      # each column bends about this row's key (one not in a column: about its first row)
//     column: 15      # column curvature: degrees between neighbouring rows. Keycap tops stay their padding apart
//                     # (the bend's axis is above them, `cap` over the plates), so the plates open up below them
//     row: 5          # row curvature: degrees between neighbouring columns, about the center column (as far across
//                     # as each key is from that column's line)
//     center: col3    # the column the row curvature is about (default the first)
//     cap: 12         # the keycap tops' height above the plate tops, where the keys keep their pitch
//     pitch: [u, u]   # the distances that make one row or column of the angles (default the center column's
//                     # spread and each column's home key's padding)
//     lift: 0         # how much a column is raised
//     tent: 0         # the zone turned about the y axis through the center column's home key: + lifts the -x side
//     tilt: 0         # and about the x axis: + lifts the +y side
//     z: 0            # the height of that home key's plate top above the floor
//
// A column's own `curve` (points.zones.<zone>.columns.<col>.curve) can set its column, home and lift, and roll it
// about its own line (roll: degrees, + lifting its -x side).
//
// The transforms are arrays of 16 numbers, column-major as three.js and manifold-3d have them.

const a = require('./assert')

const DEG = Math.PI / 180

const identity = exports.identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

const multiply = exports.multiply = (A, B) => {
    const C = new Array(16)
    for (let col = 0; col < 4; col++) {
        for (let row = 0; row < 4; row++) {
            let sum = 0
            for (let k = 0; k < 4; k++) sum += A[k * 4 + row] * B[col * 4 + k]
            C[col * 4 + row] = sum
        }
    }
    return C
}

const chain = exports.chain = (...matrices) => matrices.reduce((acc, M) => multiply(acc, M), identity())

const translation = exports.translation = ([x, y, z = 0]) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]

// a turn of deg degrees about the line through p along the unit vector d, right-handed
const rotation = exports.rotation = (d, deg, p = [0, 0, 0]) => {
    if (!deg) return identity()
    const t = deg * DEG, c = Math.cos(t), s = Math.sin(t), C = 1 - c
    const [x, y, z] = d
    const R = [
        c + x * x * C, y * x * C + z * s, z * x * C - y * s, 0,
        x * y * C - z * s, c + y * y * C, z * y * C + x * s, 0,
        x * z * C + y * s, y * z * C - x * s, c + z * z * C, 0,
        0, 0, 0, 1,
    ]
    return chain(translation(p), R, translation([-p[0], -p[1], -(p[2] || 0)]))
}

// the inverse of a rigid transform (a mirror's too: its turn is orthogonal)
const invert = exports.invert = M => {
    const R = [M[0], M[4], M[8], 0, M[1], M[5], M[9], 0, M[2], M[6], M[10], 0, 0, 0, 0, 1]
    const t = apply(R, [M[12], M[13], M[14]])
    R[12] = -t[0]; R[13] = -t[1]; R[14] = -t[2]
    return R
}

const apply = exports.apply = (M, [x, y, z = 0]) => [
    M[0] * x + M[4] * y + M[8] * z + M[12],
    M[1] * x + M[5] * y + M[9] * z + M[13],
    M[2] * x + M[6] * y + M[10] * z + M[14],
]

// a direction turned (no translation)
const turn = exports.turn = (M, [x, y, z = 0]) => [
    M[0] * x + M[4] * y + M[8] * z,
    M[1] * x + M[5] * y + M[9] * z,
    M[2] * x + M[6] * y + M[10] * z,
]

// a point's flat frame: at (x, y), turned r degrees about z
const flat = exports.flat = point => multiply(translation([point.x, point.y, 0]), rotation([0, 0, 1], point.r))

// the mirror image x -> 2 * axis - x
const mirror = exports.mirror = axis => [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2 * axis, 0, 0, 1]

// A fold carried along when its point is moved in the plane by G (a turn about z, or a mirror): the folded layout
// moves the same way
const conjugate = exports.conjugate = (fold, G) => fold && chain(G, fold, invert(G))

// a point's fold, the identity for one that has none (a flat key)
const foldOf = exports.foldOf = point => (point && point.meta && point.meta.fold) || identity()

// a point's 3D frame: its fold after its flat frame
exports.frame = point => multiply(foldOf(point), flat(point))

const columnDir = r => [-Math.sin(r * DEG), Math.cos(r * DEG)]
const rowDir = r => [Math.cos(r * DEG), Math.sin(r * DEG)]
const dot = (p, q) => p[0] * q[0] + p[1] * q[1]
const sub = (p, q) => [p[0] - q[0], p[1] - q[1]]

const CURVE_KEYS = ['home', 'column', 'row', 'center', 'cap', 'pitch', 'lift', 'tent', 'tilt', 'z']
const COLUMN_KEYS = ['home', 'column', 'lift', 'roll']

exports.check = (config, name) => {
    a.unexpected(a.sane(config, name, 'object')(), name, CURVE_KEYS)
    return config
}
exports.checkColumn = (config, name) => {
    a.unexpected(a.sane(config, name, 'object')(), name, COLUMN_KEYS)
    return config
}

// A bend of angle degrees per pitch along the plane direction along, about a line across it (direction across) above
// the home point at the keycap level: a point at v along it from home is taken back to home, then turned by
// angle * v / pitch about that line, which is pitch / (2 sin(angle / 2)) above the keycap tops; keycap tops a pitch
// apart stay a pitch apart. sign: which way the turn goes for the far keys to face back toward home.
const bend = (angle, pitch, cap, home, along, across, v, sign) => {
    if (!angle) return identity()
    const radius = pitch / (2 * Math.sin(angle * DEG / 2))
    return multiply(
        rotation([across[0], across[1], 0], sign * angle * v / pitch, [home[0], home[1], cap + radius]),
        translation([-v * along[0], -v * along[1], 0]))
}

// The folds of a zone's keys, by name. cols: the zone's columns in order, each {name, curve (its own settings, or
// {}), home: {p, r} (where the column's anchor is at its home row: its place and turn), pitch (the padding there),
// spread, keys: [{name, p}] (each key's place)}. The flat layout is renderZone's: before the zone's rotate.
exports.zoneFolds = (zoneName, curve, cols, units) => {
    const qname = `points.zones.${zoneName}.curve`
    const num = (value, name, fallback = 0) => a.sane(value ?? fallback, name, 'number')(units)
    const centerName = curve.center ?? cols[0].name
    const center = cols.find(col => col.name === centerName)
    a.assert(center, `Field "${qname}.center" is "${centerName}", which is no column of zone "${zoneName}"!`)
    const pitch = curve.pitch === undefined ? [] : a.numarr(curve.pitch, `${qname}.pitch`, 2)(units)
    const cap = num(curve.cap, `${qname}.cap`, 12)
    const rowAngle = num(curve.row, `${qname}.row`)
    const pitchX = pitch[0] ?? center.spread
    const p0 = center.home.p
    const along0 = columnDir(center.home.r), across0 = rowDir(center.home.r)
    const place = chain(
        translation([0, 0, num(curve.z, `${qname}.z`)]),
        rotation([1, 0, 0], num(curve.tilt, `${qname}.tilt`), [p0[0], p0[1], 0]),
        rotation([0, 1, 0], num(curve.tent, `${qname}.tent`), [p0[0], p0[1], 0]))
    const folds = {}
    for (const col of cols) {
        const cname = `points.zones.${zoneName}.columns.${col.name}.curve`
        const own = col.curve || {}
        const columnAngle = num(own.column ?? curve.column, own.column !== undefined ? `${cname}.column` : `${qname}.column`)
        const lift = num(own.lift ?? curve.lift, own.lift !== undefined ? `${cname}.lift` : `${qname}.lift`)
        const roll = num(own.roll, `${cname}.roll`)
        const ph = col.home.p
        const along = columnDir(col.home.r), across = rowDir(col.home.r)
        const pitchY = pitch[1] ?? col.pitch
        for (const key of col.keys) {
            // across the columns, about the center column's line, as far as the key is from it (a key shifted out of
            // its column's line bends where it is); then along its column, about the column's home
            const s = dot(sub(key.p, p0), across0)
            const v = dot(sub(key.p, ph), along)
            folds[key.name] = chain(
                place,
                translation([0, 0, lift]),
                bend(rowAngle, pitchX, cap, p0, across0, along0, s, -1),
                rotation([along[0], along[1], 0], roll, [ph[0], ph[1], cap]),
                bend(columnAngle, pitchY, cap, ph, along, across, v, 1))
        }
    }
    return folds
}
