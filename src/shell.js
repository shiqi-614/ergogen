// The top of a curved case (cases: what: shell), Dactyl-style, from keys with folds (curve.js): each key's plate, the
// web between the plates and the walls down to the floor.
//
// The plates are the keys' own rectangles (width by height), `plate` thick under their tops. The web fills the gaps
// between them that are up to twice `web` wide: in the flat layout the plates united are grown by `web` and shrunk
// back, the plates taken out of that again, and what is left triangulated; each corner of a triangle goes with the key
// whose plate it is on (or else is nearest), so in 3D the triangle stretches between its keys' plates, `plate` thick.
// The walls go round the outside of the grown and shrunk region: from each stretch of its edge, `wall` thick, out
// `out` and down `drop` from the plate's edge, square to the plate (in its key's frame, as Dactyl's walls are: so they
// keep clear of what hangs under a tilted plate, its board and the switch's socket), then straight down to z = floor.
// A key can have its own `out` and `drop` (points: key.shell) for the walls along its plate's edges: 0 out takes them
// straight down from the edge, for a plate with nothing under it past its opening.
// Walls that come closer to each other than twice `close`, seen from above, are joined (0, the default, for none):
// the outline closed by `close` (grown by it and shrunk back), and each piece that adds filled from the floor up, as
// high as the walls beside it. Where two keys' walls stand at different outs side by side (a key's own beside the
// case's), the stretch between them can leave such a slit.
const curve = require('./curve')
const {offsetRound} = require('./manifold')

const EPS = 1e-6
// how near two points of the flat outlines (or a point and an edge) count as one (mm): what the region and the web are
// simplified by
const SNAP = 1e-4
// how far the pieces reach into each other (mm), and the walls' stretches past their ends along the edge (more, so
// that at a sharp corner they still cross into the next one after reaching OVERLAP into the plates)
const OVERLAP = 0.01
const JOIN = 0.1
// how much farther out than its two edges' a wall's corner may go (a miter limit, for sharp corners)
const MITER = 2

// a key's plate rectangle in the flat layout: its corners counter-clockwise, and to tell how far a point is from it
const plateOf = (name, point, walls = {}) => {
    const w = point.meta.width, h = point.meta.height
    const r = point.r * Math.PI / 180, c = Math.cos(r), s = Math.sin(r)
    const toFlat = ([x, y]) => [point.x + x * c - y * s, point.y + x * s + y * c]
    const corners = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(toFlat)
    // how far a flat point is outside the rectangle (0 on or in it)
    const distance = ([x, y]) => {
        const dx = x - point.x, dy = y - point.y
        const lx = dx * c + dy * s, ly = -dx * s + dy * c
        return Math.hypot(Math.max(0, Math.abs(lx) - w / 2), Math.max(0, Math.abs(ly) - h / 2))
    }
    return {name, point, w, h, corners, distance, fold: curve.foldOf(point), frame: curve.frame(point), walls}
}

// The key a flat point goes with: the plate it is on, or else the nearest
const ownerOf = (plates, p) => {
    let best = null, bestDistance = Infinity
    for (const plate of plates) {
        const d = plate.distance(p)
        if (d < bestDistance - EPS) {
            best = plate
            bestDistance = d
        }
    }
    return best
}

// Where a flat point goes in 3D, at the plate's top (depth 0) or below it, with the key it goes with
const lift = (plate, p, depth = 0) => curve.apply(plate.fold, [p[0], p[1], -depth])

// a list of points' convex hull, or null where they have no volume
const hullOf = (wasm, points) => {
    const solid = wasm.Manifold.hull(points)
    if (solid.isEmpty() || solid.volume() < 1e-9) {
        solid.delete()
        return null
    }
    return solid
}

// The region of the plates and the web, in the flat layout, and the web alone
const regions = (wasm, plates, web) => {
    const rects = plates.map(p => wasm.CrossSection.ofPolygons([p.corners]))
    const united = wasm.CrossSection.union(rects)
    rects.forEach(r => r.delete())
    const grown = united.offset(web, 'Miter', 4)
    const closed = grown.offset(-web, 'Miter', 4)
    const region = closed.simplify(SNAP)
    const gaps = region.subtract(united)
    const gapsClean = gaps.simplify(SNAP)
    for (const s of [united, grown, closed, gaps]) s.delete()
    return {region, gaps: gapsClean}
}

// The plates' boxes
const plateSolids = (wasm, plates, thickness) => plates.map(plate => {
    const box = wasm.Manifold.cube([plate.w, plate.h, thickness], true)
    const placed = box.translate([0, 0, -thickness / 2]).transform(plate.frame)
    box.delete()
    return placed
})

// The web: the gaps triangulated, each triangle a slab between its corners' keys
const webSolids = (wasm, plates, gaps, thickness) => {
    const polygons = gaps.toPolygons()
    const flatPoints = polygons.flat()
    if (flatPoints.length < 3) return []
    const triangles = wasm.triangulate(polygons, EPS)
    const owners = flatPoints.map(p => ownerOf(plates, p))
    const solids = []
    for (const tri of triangles) {
        const points = []
        // each triangle a little bigger than it is (OVERLAP out from its middle), so that the slabs overlap where they
        // meet instead of touching: faces that coincide exactly can leave slits and specks in the union
        const mid = [0, 1].map(k => tri.reduce((sum, i) => sum + flatPoints[i][k], 0) / 3)
        for (const i of tri) {
            const p = flatPoints[i], owner = owners[i]
            const d = [p[0] - mid[0], p[1] - mid[1]], l = Math.hypot(...d) || 1
            const q = [p[0] + d[0] / l * OVERLAP, p[1] + d[1] / l * OVERLAP]
            points.push(lift(owner, q, -OVERLAP), lift(owner, q, thickness + OVERLAP))
        }
        const solid = hullOf(wasm, points)
        if (solid) solids.push(solid)
    }
    return solids
}

// The outward normal (flat) at each corner of a counter-clockwise loop: the mean of its two edges', as long as it takes
// to be 1 out from both (up to MITER), so that a wall is as thick and as far out at its corners as along its edges
const cornerNormals = loop => loop.map((p, i) => {
    const prev = loop[(i + loop.length - 1) % loop.length], next = loop[(i + 1) % loop.length]
    const n1 = [p[1] - prev[1], prev[0] - p[0]], n2 = [next[1] - p[1], p[0] - next[0]]
    const l1 = Math.hypot(...n1) || 1, l2 = Math.hypot(...n2) || 1
    const n = [n1[0] / l1 + n2[0] / l2, n1[1] / l1 + n2[1] / l2]
    const l = Math.hypot(...n) || 1
    const out = Math.min(MITER, 1 / Math.max(1e-9, (n[0] * n1[0] / l1 + n[1] * n1[1] / l1) / l))
    return [n[0] / l * out, n[1] / l * out]
})

// A loop with every point of others that is on one of its edges put in there, in order: the web's corners along the
// region's edge, so that the walls meet the web where its triangles end
const withPointsOn = (loop, others) => {
    const out = []
    loop.forEach((a, i) => {
        const b = loop[(i + 1) % loop.length]
        out.push(a)
        const d = [b[0] - a[0], b[1] - a[1]], len2 = d[0] * d[0] + d[1] * d[1]
        if (len2 < EPS) return
        const on = []
        for (const p of others) {
            const t = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / len2
            if (t <= EPS || t >= 1 - EPS) continue
            const q = [a[0] + t * d[0], a[1] + t * d[1]]
            if (Math.hypot(p[0] - q[0], p[1] - q[1]) < SNAP) on.push({t, p})
        }
        on.sort((x, y) => x.t - y.t).forEach(({p}) => out.push(p))
    })
    return out
}

// A loop's shoelace sum: twice its signed area, > 0 when it goes counter-clockwise (an outside edge of a region; the
// clockwise loops are holes in it)
const shoelace = loop => {
    let area = 0
    loop.forEach((p, i) => {
        const q = loop[(i + 1) % loop.length]
        area += p[0] * q[1] - q[0] * p[1]
    })
    return area
}

// The walls round the region's outside
const wallSolids = (wasm, plates, region, gaps, options) => {
    const {plate: thickness, wall, floor} = options
    const gapPoints = gaps.toPolygons().flat()
    const solids = []
    // the region's outside edges
    for (const raw of region.toPolygons()) {
        if (shoelace(raw) <= 0) continue
        const loop = withPointsOn(raw, gapPoints)
        const normals = cornerNormals(loop)
        const owners = loop.map(p => ownerOf(plates, p))
        // the wall's points at a flat point p of the edge (going with owner, n its outward normal there), in the
        // owner's frame: the plate's edge at its top and bottom, the wall's top outside it (as high as the plate's),
        // where it starts going straight down (inside and out: out and drop from the plate's top edge) and that on
        // the floor; and those two a little up into the lip, where the foot starts, so that the two overlap
        const post = (p, owner, n) => {
            const {out, drop} = {...options, ...owner.walls}
            const at = (d, depth) => lift(owner, [p[0] + n[0] * d, p[1] + n[1] * d], depth)
            const top = at(0, -OVERLAP), bottom = at(0, thickness + OVERLAP), upper = at(wall, -OVERLAP)
            const inner = at(out, drop), outer = at(out + wall, drop)
            for (const q of [inner, outer]) q[2] = Math.max(q[2], floor + EPS)
            const middle = [0, 1, 2].map(k => (top[k] + bottom[k] + upper[k] + inner[k] + outer[k]) / 5)
            const into = q => {
                const d = [0, 1, 2].map(k => middle[k] - q[k]), l = Math.hypot(...d)
                const t = l > EPS ? Math.min(0.5, JOIN / l) : 0
                return q.map((v, k) => v + d[k] * t)
            }
            return {top, bottom, upper, inner, outer, innerUp: into(inner), outerUp: into(outer),
                innerFloor: [inner[0], inner[1], floor], outerFloor: [outer[0], outer[1], floor]}
        }
        loop.forEach((pa, i) => {
            const j = (i + 1) % loop.length, pb = loop[j]
            const e = [pb[0] - pa[0], pb[1] - pa[1]], l = Math.hypot(...e)
            if (l < EPS) return
            // each stretch a little longer and a little into the plates, so that the pieces overlap (see webSolids)
            const u = [e[0] / l * JOIN, e[1] / l * JOIN], outward = [e[1] / l * OVERLAP, -e[0] / l * OVERLAP]
            const a = post([pa[0] - u[0] - outward[0], pa[1] - u[1] - outward[1]], owners[i], normals[i])
            const b = post([pb[0] + u[0] - outward[0], pb[1] + u[1] - outward[1]], owners[j], normals[j])
            const lip = hullOf(wasm, [a.top, a.bottom, a.upper, a.inner, a.outer, b.top, b.bottom, b.upper, b.inner, b.outer])
            const foot = hullOf(wasm, [a.innerUp, a.outerUp, a.inner, a.outer, a.innerFloor, a.outerFloor,
                b.innerUp, b.outerUp, b.inner, b.outer, b.innerFloor, b.outerFloor])
            if (lip) solids.push(lip)
            if (foot) solids.push(foot)
        })
    }
    return solids
}

// keys: [{name, point, walls}] (walls: the key's own {out, drop}, or none), options: {plate, web, wall, out, drop, floor,
// close}
exports.build = (wasm, keys, options) => {
    const plates = keys.map(({name, point, walls}) => plateOf(name, point, walls))
    const {region, gaps} = regions(wasm, plates, options.web)
    const solids = [
        ...plateSolids(wasm, plates, options.plate),
        ...webSolids(wasm, plates, gaps, options.plate),
        ...(options.wall > 0 ? wallSolids(wasm, plates, region, gaps, options) : []),
    ]
    region.delete()
    gaps.delete()
    const united = wasm.Manifold.union(solids)
    solids.forEach(s => s.delete())
    const clean = withoutSpecks(wasm, united)
    return options.close > 0 ? closeGaps(wasm, clean, options.close) : clean
}

// The gaps between walls narrower than twice close, seen from above, filled: each piece the closed outline adds, from
// under the shell to over it, cut out of the hull of the shell within JOIN of it (the walls on its sides, as high as
// they go), OVERLAP into them
const closeGaps = (wasm, solid, close) => {
    const print = exports.footprint(wasm, solid)
    if (!print) return solid
    const {section} = print
    const grown = offsetRound(section, close)
    const closed = offsetRound(grown, -close)
    const added = closed.subtract(section)
    const {min, max} = solid.boundingBox()
    const column = (piece, by) => {
        const around = offsetRound(piece, by)
        const prism = around.extrude(max[2] - min[2] + 2)
        const placed = prism.translate([0, 0, min[2] - 1])
        around.delete()
        prism.delete()
        return placed
    }
    const fills = []
    for (const piece of added.decompose()) {
        if (piece.area() > EPS) {
            const around = column(piece, JOIN), beside = solid.intersect(around), hull = beside.hull()
            const inside = column(piece, OVERLAP), fill = hull.intersect(inside)
            if (fill.isEmpty()) fill.delete()
            else fills.push(fill)
            for (const m of [around, beside, hull, inside]) m.delete()
        }
        piece.delete()
    }
    for (const s of [section, grown, closed, added]) s.delete()
    if (!fills.length) return solid
    const joined = wasm.Manifold.union([solid, ...fills])
    fills.forEach(f => f.delete())
    solid.delete()
    return joined
}

// A union of many pieces can leave specks of no volume beside it (corners of pieces that only just meet), and slivers
// of no thickness on it: simplified away (by a micrometre), the specks then left out
const withoutSpecks = (wasm, input) => {
    const solid = input.simplify(1e-3)
    input.delete()
    const pieces = solid.decompose()
    if (pieces.length < 2) {
        pieces.forEach(p => p.delete())
        return solid
    }
    const kept = pieces.filter(p => Math.abs(p.volume()) >= 1e-3)
    const clean = wasm.Manifold.compose(kept)
    pieces.forEach(p => p.delete())
    solid.delete()
    return clean
}

// The outline of a solid seen from above, filled, and its lowest level (a case's floor plate goes under all of it),
// or null. Its shadow, not its cross-section where it stands: an opening at the bottom of a wall (a slot a plug goes
// out by, open at the bottom so that the floor comes off with the board on it) would leave the walls' ring open
// there, and the floor only the walls' feet. A shell's walls go straight down from their outermost, so the two are
// the same without such openings.
exports.footprint = (wasm, solid) => {
    const {min} = solid.boundingBox()
    const section = solid.project()
    const outsides = section.toPolygons().filter(loop => shoelace(loop) > 0)
    section.delete()
    if (!outsides.length) return null
    return {section: wasm.CrossSection.ofPolygons(outsides, 'NonZero'), bottom: min[2]}
}

exports.withoutSpecks = withoutSpecks
exports._internals = {plateOf, ownerOf, regions, cornerNormals, withPointsOn}
