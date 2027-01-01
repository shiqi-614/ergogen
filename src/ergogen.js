// ergogen: a config (YAML, JSON or KLE) in, everything it describes out. In order: the units, the key points, the
// outlines, the pcbs (their parts placed, then a KiCad board each to preview), the KiCad projects (only when asked
// for: a "Generate" on the server, through kicadgen), the cases and the assemblies.
//
// With options.tolerant (ergogen-gui's preview), every outline, pcb, case and assembly is made on its own: one that
// fails is noted in results.errors under its name (e.g. "pcbs.left": the message) and the others are still made.
// Points stay all or nothing, everything else is made of them. Without it, any failure fails the run, as before.
// The KiCad projects are made each on its own in any run, as the rest of a Generate is good without them: a pcb
// kicadgen makes none for is noted in results.errors (made for it if need be) as "kicad.<pcb>".
// With options.skip: ['cases'], the cases (the slowest part, solids and STL) and the assemblies made of them are
// left out, for a host that shows something else for now.

const u = require('./utils')
const io = require('./io')
const prepare = require('./prepare')
const units_lib = require('./units')
const points_lib = require('./points')
const outlines_lib = require('./outlines')
const cases_lib = require('./cases')
const assemblies_lib = require('./assemblies')
const pcbs_lib = require('./pcbs')
const pcbs_preview_lib = require('./pcbs_preview')
const axios = require('axios')
const stage_configs = require('./stage_configs')
const github = require('./kicad/github_fetcher')
const { role } = require('./kicad/matrix')
const version = require('../package.json').version

// the config as read, expanded: dotted keys nested, $extends merged, parameters filled in
const readConfig = (raw, logger) => {
    const [read, format] = io.interpret(raw, logger)
    logger('Interpreting format: ' + format)
    logger('Preprocessing input...')
    return prepare.parameterize(prepare.inherit(prepare.unnest(read)))
}

const checkEngine = (config, logger) => {
    if (!config.meta || !config.meta.engine) return
    logger('Checking compatibility...')
    const engine = u.semver(config.meta.engine, 'config.meta.engine')
    if (!u.satisfies(version, engine)) {
        throw new Error(`Current ergogen version (${version}) doesn't satisfy config's engine requirement (${config.meta.engine})!`)
    }
}

// The units, points, outlines and pcbs (their parts placed). A run that would show nothing (every outline a hidden
// "_" one, no pcbs) is made again in debug mode, which shows everything.
const basic = async (raw, debug = false, logger = () => {}, options = {}) => {
    const config = readConfig(raw, logger)
    // the config's text as given: what a host sent along with it (config.raw), or the text itself; none for an object
    const text = config.raw !== undefined ? config.raw : typeof raw === 'string' ? raw : undefined
    const results = text === undefined ? {} : {raw: text}
    delete config.raw
    results.canonical = u.deepcopy(config)
    results.config = config
    if (options.tolerant) results.errors = {}

    checkEngine(config, logger)

    logger('Calculating variables...')
    const units = units_lib.parse(config)
    // always, until hidePrivate: the cases and the assemblies read them (kept in debug mode only, a run without it
    // failed on every unit)
    results.units = units

    logger('Parsing points...')
    if (!config.points) throw new Error('Input does not contain a points clause!')
    const points = points_lib.parse(config.points, units)
    if (!Object.keys(points).length) throw new Error('Input does not contain any points!')
    if (debug) {
        results.points = points
        results.demo = io.twodee(points_lib.visualize(points, units), debug)
    }

    logger('Generating outlines...')
    const outlines = outlines_lib.parse(config.outlines || {}, points, units, results.errors)
    results.outlines = {}
    // every outline, the "_" ones too: the cases cut by them; hidePrivate leaves those out of what is returned
    for (const [name, outline] of Object.entries(outlines)) results.outlines[name] = io.twodee(outline, debug)

    logger('Scaffolding PCBs...')
    results.pcbs = {...await pcbs_lib.parse(results, points, units)}
    results.points = points

    const visible = names => Object.keys(names).filter(name => !name.startsWith('_')).length
    const empty = !visible(results.outlines) && !visible(results.pcbs)
    if (!debug && empty) {
        logger('Output would be empty, rerunning in debug mode...')
        const shown = await basic(raw, true, () => {}, options)
        inDebug.add(shown)
        return shown
    }
    if (debug) inDebug.add(results)
    return results
}

// the results made in debug mode, which show the "_" pcbs too
const inDebug = new WeakSet()

// The "_" pcbs, like the "_" outlines and cases, are for the others to use (their footprints for the cases' cuts, the
// assemblies' boards) and left out of what is shown, but in debug mode
const hidePrivate = results => {
    if (inDebug.has(results)) return results
    for (const part of ['outlines', 'pcbs', 'cases'])
        for (const name of Object.keys(results[part] || {})) if (name.startsWith('_')) delete results[part][name]
    // the units, which every run needs (the cases' and assemblies' expressions), are shown in debug mode only
    delete results.units
    return results
}

// what the units, points, outlines and pcbs show, "_" ones left out but in debug mode
const processBasic = async (...args) => hidePrivate(await basic(...args))

// A pcb's points for kicadgen, which draws the keys' matrix from them, a switch and a diode on each: the ones its
// switches (the footprints named key..., as kicadgen picks them) are placed on. Every unmirrored point went to each
// unmirrored pcb, and a split whose halves are two zones (RowStaggerSplit) names their rows and columns alike: both
// halves' keys in one schematic were the same matrix position twice, and kicadgen stopped. A point that carries other
// footprints only (Curved's pogo seat's socket, placed from the stick's point) is no key either: kicadgen found no
// switch for it and stopped. A pcb with no switch on a point gets them all, as before.
const pcbPoints = (points, pcb) => {
    const used = new Set(Object.entries(pcb?.footprints || {}).filter(([key]) => role(key) === 'SW')
        .map(([, f]) => f.point?.meta?.name).filter(Boolean))
    const own = Object.fromEntries(Object.entries(points).filter(([name]) => used.has(name)))
    return Object.keys(own).length ? own : points
}

// What kicadgen is sent for a pcb: the points it draws the matrix from, the pcb's name, the config's text (each zip's
// <pcb>.yaml) and the pcb but its preview board, whose footprints and modules kicadgen places in the outline it draws.
// The whole results went before, with every pcb's preview board and the zips made before this pcb's: up to 5.2 MB a
// pcb on the ErgoCai example, and kicadgen logs each request whole.
const kicadgenInput = (points, name, results) => {
    const {preview, ...pcb} = results.pcbs[name]
    return {points, pcb: {name}, results: {raw: results.raw, pcbs: {[name]: pcb}}}
}

// What kicadgen said when it answered with an error: the "details" (or the "error") of its JSON, else its text, an
// HTML page's tags left out
const kicadgenSaid = data => {
    const text = (typeof data === 'string' ? data : new TextDecoder().decode(data || new Uint8Array())).trim()
    try {
        const said = JSON.parse(text)
        const why = said?.details ?? said?.error
        if (why !== undefined && why !== null) return String(why)
    } catch (e) {
        // not JSON: a page or plain text
    }
    return text.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

// Why kicadgen made no project for a pcb, in a line: what it answered, that it did not answer in the time it is given,
// that it did not answer at all (the connection's error code: refused, no such host, reset), or the error itself when
// it was not kicadgen's
const kicadgenFailure = (error, timeout) => {
    if (!error?.isAxiosError) return String(error?.message ?? error)
    if (error.response) {
        const said = kicadgenSaid(error.response.data).slice(0, 1000)
        return `KicadGen answered ${error.response.status}${said ? `: ${said}` : ''}`
    }
    // axios's own timeout (ETIMEDOUT is the system's, connecting)
    if (error.code === 'ECONNABORTED') return `KicadGen did not answer within ${timeout / 1000} s`
    return `KicadGen did not answer (${error.code || error.message})`
}

// The KiCad project of every pcb, from kicadgen (the server's "Generate"): a zip each, base64, asked for one pcb at a
// time. A pcb kicadgen makes none for is noted in results.errors as "kicad.<pcb>", with why, and the next pcb is still
// asked for.
const kicadProjects = async (results, logger) => {
    logger('Creating KiCad Project...' + stage_configs.KICADGEN_API_URL)
    results.kicad = {}
    const timeout = stage_configs.KICADGEN_TIMEOUT_MS
    const failed = []
    const {mirror_points, normal_points} = u.splitMirrorPoints(results.points)
    for (const [name, pcbConfig] of Object.entries(results.canonical.pcbs || {})) {
        try {
            // a mirrored pcb is placed on the mirrored points
            const points = pcbPoints(pcbConfig.mirror ? mirror_points : normal_points, results.pcbs?.[name])
            const response = await axios.post(stage_configs.KICADGEN_API_URL,
                kicadgenInput(points, name, results),
                {headers: {'Content-Type': 'application/json'}, responseType: 'arraybuffer', timeout})
            results.kicad[name] = Buffer.from(response.data, 'binary').toString('base64')
        } catch (error) {
            const why = kicadgenFailure(error, timeout)
            if (!results.errors) results.errors = {}
            results.errors[`kicad.${name}`] = why
            failed.push(name)
            console.error(`No KiCad project for ${name}: ${why}`)
        }
    }
    logger(failed.length ? `KiCad projects not made: ${failed.join(', ')}` : 'Create KiCad Project without error.')
}

// Everything: what processBasic makes, then each pcb's KiCad preview board, the KiCad projects when asked for (a
// config with is_preview: false), the cases and the assemblies
const process = async (raw, debug = false, logger = () => {}, options = {}) => {
    const results = await basic(raw, debug, logger, options)

    logger('Preview PCBs...')
    const previews = await pcbs_preview_lib.parse(results.config, results.pcbs, results.errors)
    for (const [name, preview] of Object.entries(previews)) {
        results.pcbs[name].preview = {kicad_pcb: preview.kicad_pcb}
    }
    results.demo = io.twodee(points_lib.visualize(results.points, results.units), inDebug.has(results))

    if (results.canonical?.is_preview === false) await kicadProjects(results, logger)

    if ((options.skip || []).includes('cases')) {
        logger('Leaving out the cases and the assemblies, as asked')
        return hidePrivate(results)
    }

    logger('Modeling cases...')
    const cases = await cases_lib.parse(results.config, results.config.cases || {}, results.outlines, previews, results.points, results.units, results.errors)
    results.cases = {}
    // the "_" cases too, for the assemblies that stack them; hidePrivate leaves them out of what is returned
    for (const [name, made] of Object.entries(cases)) results.cases[name] = {stl: made.stl, parts: made.parts}

    if (results.config.assemblies) {
        logger('Stacking assemblies...')
        results.assemblies = assemblies_lib.parse(results.config.assemblies, results.cases, results.pcbs, units_lib.parse(results.config), results.errors, results.points)
    }
    return hidePrivate(results)
}

// Upstream ergogen's footprint and template injection (JavaScript footprints). This fork's footprints are KiCad
// files (what: github), so there is nothing to inject into: a call says so.
const inject = (type, name) => {
    throw new Error(`Injecting ${name === undefined ? 'a footprint' : `the ${type} "${name}"`} is not supported: `
        + 'this ergogen takes its footprints from KiCad files (what: github)')
}

module.exports = {
    version,
    process,
    processBasic,
    inject,
    // the points a pcb's KiCad project is drawn from (tools that make the kicadgen payloads themselves)
    pcbPoints,
    // the GitHub files the footprints come from, for a host that reads more of those repos (3D models)
    github: {
        checkRepo: github.checkRepo,
        blobOf: github.blobOf,
        rawUrl: github.rawUrl,
    },
}
