// The cases (config.cases): each a list of parts, every part a solid that is added to, subtracted from or
// intersected with the parts before it. A part is an outline extruded, the shapes of footprints on the pcbs (their
// courtyards, or the layers it asks for) extruded, or an earlier case. A case mirrored from another (mirror: from:)
// is made of that case's parts, on the mirrored outlines, each shifted and turned the mirrored way. The solids are
// built with manifold-3d and come out as STL.
//
// Each result is {stl, parts}: the STL, and for every part what it is and the 2D shape it extruded, for a host that
// shows the parts (ergogen-gui's case editor).
//
// A curved layout (points.zones.<zone>.curve, curve.js) has its cases made of other parts:
//   - what: shell     the plates of the keys its name picks (a point name, or a /regex/ of them; a mirrored case takes
//                     their mirror_ ones), the web between them and the walls down to the floor (shell.js):
//                     plate (thickness, 3), web (gaps up to twice this are bridged, 4), wall (thickness, 2.5; 0 for
//                     none), out and drop (how far out and down from the plates' edges, square to the plates, the
//                     walls go straight down, 4 and 10; a key's own, points: key.shell: {out, drop}, for the walls
//                     along its plate), floor (the walls' bottom, z = 0), close (walls closer than twice this, seen
//                     from above, joined from the floor up; 0)
//   - what: floor     a plate under the case its name names (one made before; a mirrored case takes the case
//                     mirrored from that), its outline seen from above filled (an opening at the bottom of a wall
//                     is bridged): thickness (3), inset (0)
//   - fold: true      on a pcb part, every footprint's cut goes with its key, as the key is folded into 3D (shift then
//                     moves it in the key's flat frame: down under the plate with a negative z), or by the move of a
//                     part placed with a fold of its own (pcbs.js); the cuts of footprints that are no key's stay flat
//   - fold: <point>   on an outline part, the solid goes with that point as it is folded (shift first, as above); with
//                     upright: true only to where the point is (and its turn about z), the solid's own z kept
//   - fold: true      on an outline part, each separate shape of the outline goes with the key it is on (whose
//                     rectangle has its middle, or else the nearest): an outline of shapes round every key, say

const m = require('makerjs')
const a = require('./assert')
const o = require('./operation')
const Point = require('./point')
const footprint_shape = require('./kicad/footprint_shape')
const u = require('./utils')
const outlines_lib = require('./outlines')
const anchor_mirror = require('./anchor').mirror
const manifold = require('./manifold')
const curve = require('./curve')
const shell_lib = require('./shell')

// What a footprint cuts: its largest circle grown by expand (a round hole stays round), or else its bounding box
// grown by expand on every side
const footprintCut = (extents, expand = 0) => {
    const circles = Object.entries(extents.paths || {}).filter(([, path]) => path.type === 'circle')
    if (circles.length) {
        const [id, largest] = circles.reduce((best, c) => c[1].radius > best[1].radius ? c : best)
        return {paths: {[id]: new m.paths.Circle([...largest.origin], largest.radius + expand)}}
    }
    if (extents.high !== undefined) {
        const rect = new m.models.Rectangle(extents.high[0] - extents.low[0] + expand * 2, extents.high[1] - extents.low[1] + expand * 2)
        m.model.move(rect, [extents.low[0] - expand, extents.low[1] - expand])
        return rect
    }
}

// What a footprint cuts with cut: outline: the closed shapes it draws, grown by expand (round at the corners, as an
// outline's expand is)
const drawnCut = (wasm, shape, expand = 0) => expand ? manifold.grow(wasm, shape, expand) : shape

// The entries of dict a part's name picks: the one of that name, or every one a /regex/flags matches
const matching = (dict, pattern) => {
    pattern = pattern.trim()
    if (!pattern.startsWith('/')) return dict[pattern] !== undefined ? [{key: pattern, value: dict[pattern]}] : []
    let regex
    try {
        const parts = pattern.slice(1).trim().split('/')
        const flags = parts.length > 1 ? parts.pop() : ''
        regex = new RegExp(parts.join('/').trim(), flags)
    } catch (e) {
        console.error(`Invalid regex: ${pattern}`, e)
        return []
    }
    return Object.entries(dict).filter(([key]) => regex.test(key)).map(([key, value]) => ({key, value}))
}

// Every footprint of every pcb, by "<pcb>.<footprint>" (module footprints as "<pcb>.modules.<module>.<footprint>")
const allFootprints = previews => {
    const footprints = {}
    for (const [pcb, preview] of Object.entries(previews)) {
        for (const [name, footprint] of Object.entries(preview.footprints)) footprints[`${pcb}.${name}`] = footprint
    }
    return footprints
}

// The fields only some kinds of part take, and those kinds (what:), in the order a part's are checked
const KIND_FIELDS = {
    fold: ['outline', 'pcb'], upright: ['outline'],
    plate: ['shell'], web: ['shell'], wall: ['shell'], out: ['shell'], drop: ['shell'], floor: ['shell'], close: ['shell'],
    thickness: ['floor'], inset: ['floor'],
}

// A part's settings, checked; a string part ("+outline_name") is a shorthand first
const readPart = (part, qname, outlines, solids, units) => {
    if (a.type(part)() === 'string') part = o.operation(part, {outline: Object.keys(outlines), case: Object.keys(solids)}, ['case', 'outline'])
    a.unexpected(part, qname, ['what', 'name', 'extrude', 'shift', 'rotate', 'operation', 'expand', 'layers', 'side', 'cut', 'asym',
        ...Object.keys(KIND_FIELDS)])
    const what = a.in(part.what || 'outline', `${qname}.what`, ['outline', 'case', 'pcb', 'shell', 'floor'])
    for (const [key, kinds] of Object.entries(KIND_FIELDS)) {
        a.assert(part[key] === undefined || kinds.includes(what), `Field "${qname}.${key}" is not for a part that is what: ${what}!`)
    }
    if (what === 'pcb' && part.fold !== undefined) a.sane(part.fold, `${qname}.fold`, 'boolean')()
    if (what === 'outline' && part.fold !== undefined) {
        a.assert(part.fold === true || a.type(part.fold)() === 'string', `Field "${qname}.fold" should be true or a point's name!`)
    }
    if (part.upright !== undefined) {
        a.sane(part.upright, `${qname}.upright`, 'boolean')()
        a.assert(a.type(part.fold)() === 'string', `Field "${qname}.upright" needs fold: <point>!`)
    }
    return {
        raw: part,
        what,
        shift: a.numarr(part.shift || [0, 0, 0], `${qname}.shift`, 3)(units),
        rotate: a.numarr(part.rotate || [0, 0, 0], `${qname}.rotate`, 3)(units),
        operation: a.in(part.operation || 'add', `${qname}.operation`, ['add', 'subtract', 'intersect']),
        asym: part.asym || 'both',
        // a pcb part's footprints: those on the board's front (the cuts through the case over the board), the back
        // (under it: a bottom plate's holes) or both
        side: a.in(part.side || 'front', `${qname}.side`, ['front', 'back', 'both']),
        // what a pcb part's footprint cuts: the box round what it draws on the layers (a round hole stays round), or
        // the closed shapes it draws there themselves, for a cut-out that is not a rectangle
        cut: a.in(part.cut || 'box', `${qname}.cut`, ['box', 'outline']),
    }
}

// The 2D shapes an outline or pcb part extrudes: the outlines its name picks, or the cuts of the footprints it picks
// on its side of the board (one that draws nothing on the layers is left out)
const partShapes = async (wasm, part, qname, sources, layers, expand, mirrored) => {
    const name = a.sane(part.raw.name, `${qname}.name`, 'string')()
    // a folded pcb part of a mirrored case takes the footprints of the pcb that mirrors the one it names (the source
    // case's parts on the mirrored half, as the mirrored outlines are): its name is matched against each footprint by
    // the name it has on that other pcb
    let pool = part.what === 'outline' ? sources.outlines : sources.footprints
    const aliases = {}
    if (mirrored && part.what === 'pcb' && part.raw.fold === true) {
        pool = {}
        for (const [key, value] of Object.entries(sources.footprints)) {
            const [pcb, ...rest] = key.split('.')
            const other = sources.pcbMirrors[pcb]
            if (other) {
                const alias = `${other}.${rest.join('.')}`
                pool[alias] = value
                aliases[alias] = key
            } else if (pool[key] === undefined) pool[key] = value
        }
    }
    const picked = matching(pool, name).map(({key, value}) => ({key: aliases[key] || key, value}))
    a.assert(picked.length > 0, `Field "${qname}.name" did not match any outline!`)
    const shapes = []
    for (const {key, value} of picked) {
        if (part.what === 'pcb') {
            const side = (value.config.side || 'front').toLowerCase() === 'back' ? 'back' : 'front'
            if (part.side !== 'both' && part.side !== side) continue
            const [shape, extents] = (await footprint_shape.parse(value.config, layers))()
            if (Object.entries(shape.models).length === 0 && Object.entries(shape.paths).length === 0) continue
            const cut = part.cut === 'outline' ? drawnCut(wasm, shape, expand) : footprintCut(extents, expand)
            if (!cut) continue
            shapes.push({key, outline: new Point(value.point).position(cut), point: value.point})
        } else {
            // an outline as ergogen makes it, or one that is a model already (the mirrored ones)
            shapes.push({key, outline: value.raw ? value.raw.models.export : value})
        }
    }
    return {name, shapes}
}

// A solid turned about its own middle (in x and y), then shifted
const place = (solid, rotate, shift) => {
    if (solid.isEmpty()) return solid
    const {min, max} = solid.boundingBox()
    const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2
    const centred = solid.translate([-cx, -cy, 0])
    const rotated = centred.rotate(rotate)
    const placed = rotated.translate([cx + shift[0], cy + shift[1], shift[2]])
    solid.delete(); centred.delete(); rotated.delete()
    return placed
}

// Whether a case is a prism: every part an extrusion from z = 0 that isn't shifted or rotated, the added ones of one
// height and the others at least as tall. Its solid is then rebuilt as that prism (see manifold.rebuildPrism).
const prismTracker = () => {
    let height = null, prism = true
    return {
        add(part, partHeight, first) {
            if (partHeight === null || part.shift.some(v => v !== 0) || part.rotate.some(v => v !== 0)) prism = false
            else if (first || part.operation === 'add') {
                if (height === null) height = partHeight
                else if (partHeight !== height) prism = false
            } else if (partHeight < height) prism = false
        },
        height: () => prism && height ? height : null,
    }
}

// The key a flat region is on: the point whose rectangle has the region's middle, or else the nearest; null when that
// is on the other half (an outline of shapes round every key has the other half's too)
const keyUnder = (region, points, mirrored) => {
    const {min, max} = region.bounds()
    const [x, y] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2]
    let best = null, bestName = null, bestDistance = Infinity
    for (const [name, point] of Object.entries(points)) {
        const r = point.r * Math.PI / 180, dx = x - point.x, dy = y - point.y
        const lx = dx * Math.cos(r) + dy * Math.sin(r), ly = -dx * Math.sin(r) + dy * Math.cos(r)
        const inside = Math.abs(lx) <= (point.meta.width || 0) / 2 && Math.abs(ly) <= (point.meta.height || 0) / 2
        const distance = inside ? -1 : Math.hypot(dx, dy)
        if (distance < bestDistance) {
            best = point
            bestName = name
            bestDistance = distance
        }
        if (inside) break
    }
    return best && bestName.startsWith('mirror_') === !!mirrored ? best : null
}

// a point's fold, upright: only to where it is folded to (and its turn about z there), without the tilt
const uprightFold = point => {
    const frame = curve.frame(point)
    const at = curve.apply(frame, [0, 0, 0]), x = curve.turn(frame, [1, 0, 0])
    const heading = Math.atan2(x[1], x[0]) * 180 / Math.PI
    const upright = curve.multiply(curve.translation([at[0], at[1], 0]), curve.rotation([0, 0, 1], heading))
    return curve.multiply(upright, curve.invert(curve.flat(point)))
}

const combine = (result, solid, operation) => {
    if (result === null) return solid
    const next = operation === 'subtract' ? result.subtract(solid) : operation === 'intersect' ? result.intersect(solid) : result.add(solid)
    result.delete(); solid.delete()
    return next
}

// One case's solid and what each of its parts made
const buildCase = async (wasm, caseName, caseConfig, mirrored, sources, solids, units) => {
    const parts = a.sane(a.type(caseConfig)() === 'array' ? {...caseConfig} : caseConfig, `cases.${caseName}`, 'object')()
    const made = []
    const prism = prismTracker()
    let result = null, curved = false
    for (const [partName, raw] of Object.entries(parts)) {
        const qname = `cases.${caseName}.${partName}`
        const part = readPart(raw, qname, sources.outlines, solids, units)
        if (['shell', 'floor'].includes(part.what) || part.raw.fold !== undefined) curved = true
        // the mirrored half moves and turns the other way: x shifts and turns about y and z change sign
        if (mirrored) {
            const neg = v => v === 0 ? 0 : -v
            part.shift = [neg(part.shift[0]), part.shift[1], part.shift[2]]
            part.rotate = [part.rotate[0], neg(part.rotate[1]), neg(part.rotate[2])]
        }
        let solid, partHeight = null

        if (part.what === 'outline' || part.what === 'pcb') {
            const extrude = partHeight = a.sane(part.raw.extrude || 1, `${qname}.extrude`, 'number')(units)
            const expand = a.sane(part.raw.expand || 0, `${qname}.expand`, 'number')(units)
            a.sane(part.raw.name, `${qname}.name`, 'string')()
            // an outline part is on one half: the source's (asym: source) is left off the mirrored case, the clone's
            // off the case itself
            if (part.what === 'outline' && part.asym === (mirrored ? 'source' : 'clone')) continue
            const {name, shapes} = await partShapes(wasm, part, qname, mirrored ? {...sources, outlines: sources.mirrored} : sources,
                part.raw.layers || ['F.CrtYd'], expand, mirrored)
            const pieces = [], extruded = []
            const folded = part.raw.fold === true
            a.assert(!folded || part.rotate.every(v => v === 0), `Field "${qname}.rotate" can't turn a part with fold: true (each footprint goes its own way)!`)
            for (const {key, outline, point} of shapes) {
                if (folded && part.what === 'outline') {
                    // every separate shape with the key it is on
                    const regions = manifold.regions(wasm, outline)
                    for (const region of regions) {
                        const key = keyUnder(region, sources.points, mirrored)
                        if (!key) {
                            region.delete()
                            continue
                        }
                        const solid = region.extrude(extrude)
                        const shifted = solid.translate(part.shift)
                        pieces.push(shifted.transform(curve.foldOf(key)))
                        solid.delete()
                        shifted.delete()
                        region.delete()
                    }
                    if (regions.length) extruded.push(outline)
                    continue
                }
                let piece = manifold.extrude(wasm, outline, extrude)
                if (piece && folded) {
                    // shifted in the key's flat frame, then folded with it
                    const shifted = piece.translate(part.shift)
                    piece.delete()
                    piece = shifted.transform(curve.foldOf(point))
                    shifted.delete()
                }
                if (piece) {
                    pieces.push(piece)
                    extruded.push(outline)
                } else if (part.what === 'outline' && m.measure.modelExtents(outline)) {
                    // lines that don't close into a shape are a mistake: the cut would just be missing
                    pieces.forEach(p => p.delete())
                    if (result) result.delete()
                    throw new Error(`Outline "${key}" (${qname}.name) has lines but no closed shape, so there is nothing to extrude!`)
                }
            }
            made.push({part: partName, what: part.what, name, operation: part.operation, extrude, expand, shift: part.shift, rotate: part.rotate,
                matched: pieces.length, outline: extruded.length === 0 ? null
                    : extruded.length === 1 ? extruded[0] : {models: Object.fromEntries(extruded.map((shape, i) => [i, shape]))}})
            // matching nothing, the part adds (or cuts) nothing
            if (pieces.length === 0) continue
            solid = pieces.length === 1 ? pieces[0] : wasm.Manifold.union(pieces)
            if (pieces.length > 1) pieces.forEach(p => p.delete())
            if (folded) {
                prism.add({...part, shift: [0, 0, 1]}, null, result === null)
                result = combine(result, solid, part.operation)
                continue
            }
            if (part.what === 'outline' && part.raw.fold !== undefined) {
                const name = mirrored ? anchor_mirror(part.raw.fold) : part.raw.fold
                const point = a.in(name, `${qname}.fold`, Object.keys(sources.points)) && sources.points[name]
                const shifted = solid.translate(part.shift)
                solid.delete()
                solid = shifted.transform(part.raw.upright ? uprightFold(point) : curve.foldOf(point))
                shifted.delete()
                prism.add({...part, shift: [0, 0, 1]}, null, result === null)
                result = combine(result, solid, part.operation)
                continue
            }
        } else if (part.what === 'shell') {
            const pattern = a.sane(part.raw.name, `${qname}.name`, 'string')()
            const num = (key, fallback) => a.sane(part.raw[key] ?? fallback, `${qname}.${key}`, 'number')(units)
            const options = {plate: num('plate', 3), web: num('web', 4), wall: num('wall', 2.5), out: num('out', 4), drop: num('drop', 10), floor: num('floor', 0),
                close: num('close', 0)}
            // the keys of this half, by their names on the source half
            const pool = {}
            for (const [pname, point] of Object.entries(sources.points)) {
                if (pname.startsWith('mirror_') !== !!mirrored) continue
                pool[mirrored ? pname.slice(7) : pname] = {name: pname, point}
            }
            const picked = matching(pool, pattern)
            a.assert(picked.length > 0, `Field "${qname}.name" did not match any point!`)
            // a key's own out and drop (key.shell), for the walls along its plate
            const keys = picked.map(({value}) => {
                const own = value.point.meta.shell
                if (own === undefined) return value
                const where = `points.${value.name}.shell`
                a.unexpected(own, where, ['out', 'drop'])
                const walls = {}
                for (const [key, v] of Object.entries(own)) walls[key] = a.sane(v, `${where}.${key}`, 'number')(units)
                return {...value, walls}
            })
            solid = shell_lib.build(wasm, keys, options)
            made.push({part: partName, what: part.what, name: pattern, operation: part.operation, extrude: null, expand: 0,
                shift: part.shift, rotate: part.rotate, matched: picked.length, outline: null})
        } else if (part.what === 'floor') {
            const of = mirrored ? sources.mirrorOf[part.raw.name] : part.raw.name
            a.assert(of !== undefined, `Field "${qname}.name" is "${part.raw.name}", which no case mirrors!`)
            a.in(of, `${qname}.name`, Object.keys(solids))
            const thickness = a.sane(part.raw.thickness ?? 3, `${qname}.thickness`, 'number')(units)
            const inset = a.sane(part.raw.inset ?? 0, `${qname}.inset`, 'number')(units)
            const footprint = shell_lib.footprint(wasm, solids[of])
            a.assert(footprint, `The case "${of}" (${qname}.name) has nothing to stand on!`)
            let section = footprint.section
            if (inset) {
                const inner = section.offset(-inset, 'Round', 2, 32)
                section.delete()
                section = inner
            }
            const plate = section.extrude(thickness)
            solid = plate.translate([0, 0, footprint.bottom - thickness])
            plate.delete()
            section.delete()
            made.push({part: partName, what: part.what, name: of, operation: part.operation, extrude: thickness, expand: -inset,
                shift: part.shift, rotate: part.rotate, matched: 1, outline: null})
        } else {
            a.in(part.raw.name, `${qname}.name`, Object.keys(solids))
            solid = solids[part.raw.name].translate([0, 0, 0])
            made.push({part: partName, what: part.what, name: part.raw.name, operation: part.operation, extrude: null, expand: 0,
                shift: part.shift, rotate: part.rotate, matched: 1, outline: null})
        }

        solid = place(solid, part.rotate, part.shift)
        prism.add(part, partHeight, result === null)
        result = combine(result, solid, part.operation)
    }
    const height = prism.height()
    let finished = !result ? new wasm.Manifold() : height ? manifold.rebuildPrism(result, height) : result
    // a curved case's booleans can leave specks of no volume beside it, where pieces only just meet: left out
    if (result && curved) finished = shell_lib.withoutSpecks(wasm, finished)
    return {solid: finished, parts: made}
}

exports.parse = async (config, cases_config, outlines, previews, points, units, errors) => {
    a.sane(cases_config, 'cases', 'object')()
    // the mirrored outlines, as io.twodee originates them, without the DXF and SVG it would also render
    const mirrored = {}
    for (const [name, outline] of Object.entries(outlines_lib.mirrored(config.outlines || {}, points, units, errors))) {
        mirrored[name] = {raw: m.model.originate({models: {export: u.deepcopy(outline)}, units: 'mm'})}
    }
    // which case mirrors which, for the parts of a mirrored case that name a case
    const mirrorOf = {}
    for (const [name, own] of Object.entries(cases_config)) if (own && own.mirror) mirrorOf[own.mirror.from] = name
    // which pcb mirrors which, both ways, for the folded parts of a mirrored case
    const pcbMirrors = {}
    for (const [name, pcb] of Object.entries(config.pcbs || {})) {
        if (pcb && pcb.mirror && pcb.mirror.from) {
            pcbMirrors[pcb.mirror.from] = name
            pcbMirrors[name] = pcb.mirror.from
        }
    }
    const sources = {outlines, mirrored, footprints: allFootprints(previews), points, mirrorOf, pcbMirrors}

    const wasm = await manifold.load()
    // every case's solid stays alive until the last case is built: later cases can be made of earlier ones
    const solids = {}
    const results = {}
    try {
        for (const [name, own] of Object.entries(cases_config)) {
            // with errors (the tolerant mode), a case that fails is left out (cases made of it then fail too) and the
            // others go on
            await u.attempt(errors, `cases.${name}`, async () => {
                const isMirror = !!own.mirror
                const caseConfig = isMirror ? cases_config[own.mirror.from] : own
                const {solid, parts} = await buildCase(wasm, name, caseConfig, isMirror, sources, solids, units)
                solids[name] = solid
                results[name] = {stl: manifold.toStl(solid), parts}
            })
        }
    } finally {
        Object.values(solids).forEach(s => s.delete())
    }
    return results
}
