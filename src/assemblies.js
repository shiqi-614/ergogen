// How case parts and a board fit together, for showing them together (ergogen-gui's 3D board view):
// config.assemblies, each a stack of case parts from the bottom up, every part sitting on the one below it, and
// the board it holds.
//
//   assemblies:
//     right:
//       stack: [right_bottom, right_gap, ...]   # an entry can also be {name, gap, z}: space below the part, or
//                                               # the height of its bottom (the parts above stack on from there)
//       pcb:                                    # or just its name, to lie at z = 0
//         name: ergo_cai_right
//         top: right_gap                        # its top level with that part's top; or `on: <part>`, lying on
//                                               # it; or `z: <height>` of its bottom. `shift` moves it up or down
//                                               # fold: <z> (a curved layout's, see curve.js): every footprint
//                                               # goes with its key, the board's top z under the key's plate top
//                                               # (MX: -5), as single-key boards; the board itself is not shown
//       parts:                                  # other 3D models, e.g. a module board on standoffs
//         - name: e-paper
//           model: "${ERGOCAI_MODULES}/e-paper/2.13inch/2.13inch.glb"   # a model path, as footprints name them
//           at_module: e-paper                  # where it goes: at that module of the pcb, turned with it
//                                               # (without it, at the board's origin; `module` is its old name),
//                                               # or `where:` an anchor, as outlines place shapes: a point of the
//                                               # layout, shifted and turned (e.g. a case screw, for a part under it)
//           rotate: 180                         # turned that much more on its place, e.g. a module that goes
//                                               # on its mount the other way round
//           z: 30                               # how high: its z = 0 that far above the stack's bottom
//
// Each result is {pcb, layers: [{name, z, height}], parts: [{name, model, x, y, r, z}]}, z being a bottom's height,
// and pcb null or {name, z, thickness, shift, top, on}: how it was placed, for a host that moves it and writes the
// config back. A folded pcb has fold (its z) and folds: [{x, y, fold}], each footprint's place in the flat layout and
// its key's fold, for the host to find its footprints by. A case part's height is the top of its solid, which cases.js
// extrudes up from z = 0.
const a = require('./assert')
const u = require('./utils')
const anchor = require('./anchor').parse
const curve = require('./curve')

// the preview board's thickness (kicad/preview_pcb.js)
const PCB_THICKNESS = 1.6

const stlTop = (stl) => {
    const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength)
    const count = view.getUint32(80, true)
    let top = 0
    for (let i = 0; i < count; i++) {
        for (let k = 0; k < 3; k++) top = Math.max(top, view.getFloat32(84 + 50 * i + 12 + 12 * k + 8, true))
    }
    return top
}

const parseStack = (stack, name, cases, units) => {
    const layers = []
    let z = 0
    stack.forEach((raw, i) => {
        const entry = a.type(raw)() === 'string' ? {name: raw} : raw
        const qname = `${name}.stack[${i}]`
        a.sane(entry, qname, 'object')()
        a.unexpected(entry, qname, ['name', 'gap', 'z'])
        const part = a.in(entry.name, `${qname}.name`, Object.keys(cases))
        if (entry.z !== undefined) z = a.sane(entry.z, `${qname}.z`, 'number')(units)
        z += a.sane(entry.gap || 0, `${qname}.gap`, 'number')(units)
        const height = stlTop(cases[part].stl)
        layers.push({name: part, z, height})
        z += height
    })
    return layers
}

const parsePcb = (raw, name, layers, pcbs, units) => {
    const pcb = a.type(raw)() === 'string' ? {name: raw} : raw
    a.sane(pcb, name, 'object')()
    a.unexpected(pcb, name, ['name', 'top', 'on', 'z', 'shift', 'fold'])
    const pcb_name = a.in(pcb.name, `${name}.name`, Object.keys(pcbs))
    const placing = ['top', 'on', 'z', 'fold'].filter(key => pcb[key] !== undefined)
    a.assert(placing.length <= 1, `Field "${name}" can only have one of top, on, z and fold!`)
    if (pcb.fold !== undefined) {
        const depth = a.sane(pcb.fold, `${name}.fold`, 'number')(units)
        const footprints = [...Object.values(pcbs[pcb_name].footprints || {}),
            ...Object.values(pcbs[pcb_name].modules || {}).flatMap(m => Object.values(m.footprints || {}))]
        const folds = footprints.map(({point}) => ({x: point.x, y: point.y, fold: curve.foldOf(point)}))
        return {name: pcb_name, z: 0, thickness: PCB_THICKNESS, shift: 0, top: null, on: null, fold: depth, folds}
    }
    const layer = key => {
        const part = a.in(pcb[key], `${name}.${key}`, layers.map(l => l.name))
        return layers.find(l => l.name === part)
    }
    let z = 0
    if (pcb.top !== undefined) {
        const l = layer('top')
        z = l.z + l.height - PCB_THICKNESS
    } else if (pcb.on !== undefined) {
        const l = layer('on')
        z = l.z + l.height
    } else if (pcb.z !== undefined) {
        z = a.sane(pcb.z, `${name}.z`, 'number')(units)
    }
    const shift = a.sane(pcb.shift || 0, `${name}.shift`, 'number')(units)
    return {name: pcb_name, z: z + shift, thickness: PCB_THICKNESS, shift, top: pcb.top || null, on: pcb.on || null}
}

const parseParts = (raw, name, pcb, pcbs, points, units) => a.sane(raw, name, 'array')().map((part, i) => {
    const qname = `${name}[${i}]`
    a.sane(part, qname, 'object')()
    a.unexpected(part, qname, ['name', 'model', 'at_module', 'module', 'where', 'rotate', 'z'])
    const model = a.sane(part.model, `${qname}.model`, 'string')()
    a.assert(part.at_module === undefined || part.module === undefined, `Field "${qname}" has both at_module and module (its old name)!`)
    const key = part.module !== undefined ? 'module' : 'at_module'
    a.assert(part.where === undefined || part[key] === undefined, `Field "${qname}" has both where and ${key}!`)
    let [x, y, r] = [0, 0, 0]
    if (part[key] !== undefined) {
        a.assert(pcb, `Field "${qname}.${key}" needs the assembly's pcb!`)
        const modules = pcbs[pcb.name].modules || {}
        const point = modules[a.in(part[key], `${qname}.${key}`, Object.keys(modules))].point
        ;[x, y, r] = [point.x, point.y, point.r || 0]
    } else if (part.where !== undefined) {
        const point = anchor(part.where, `${qname}.where`, points)(units)
        ;[x, y, r] = [point.x, point.y, point.r]
    }
    // turned on its place by rotate (degrees, as the module's own turn): a module that goes on its mount the other way round
    r += a.sane(part.rotate || 0, `${qname}.rotate`, 'number')(units)
    return {name: part.name || model.split('/').pop(), model, x, y, r, z: a.sane(part.z || 0, `${qname}.z`, 'number')(units)}
})

// cases: ergogen's case results ({name: {stl}}), pcbs: its pcb results, points: the layout's (for where)
exports.parse = (config, cases, pcbs, units, errors, points = {}) => {
    a.sane(config, 'assemblies', 'object')()
    const results = {}
    for (const [name, assembly] of Object.entries(config)) {
        const qname = `assemblies.${name}`
        // with errors (the tolerant mode), an assembly that fails is left out and the others go on
        u.attemptSync(errors, qname, () => {
            a.sane(assembly, qname, 'object')()
            a.unexpected(assembly, qname, ['stack', 'pcb', 'parts'])
            const layers = parseStack(a.sane(assembly.stack || [], `${qname}.stack`, 'array')(), qname, cases, units)
            const pcb = assembly.pcb === undefined ? null : parsePcb(assembly.pcb, `${qname}.pcb`, layers, pcbs, units)
            const parts = parseParts(assembly.parts || [], `${qname}.parts`, pcb, pcbs, points, units)
            results[name] = {pcb, layers, parts}
        })
    }
    return results
}
