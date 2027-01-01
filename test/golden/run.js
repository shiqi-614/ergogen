// A before/after check for refactoring: runs ergogen on the example configs and keeps a summary of everything it
// makes (points, outlines, pcbs and their previews, cases, assemblies, errors), to compare a later run against.
//
//   node test/golden/run.js --save     keep the summaries in test/golden/snapshots
//   node test/golden/run.js --check    run again and list what differs (exit 1 if anything does)
//
// The footprint libraries come from local clones, at their committed HEAD, instead of GitHub (no network, no rate
// limit, and the same files every run): ERGOCAI_LIB and ERGOCAI_MODULES name the clones, ~/Development/ErgoCaiLib and
// ~/Development/ErgoCai.modules by default. The ErgoCai, RowStaggerSplit and ErgoCai Curved configs are ergogen-gui's
// examples as committed (ERGOGEN_GUI): a run that can't read them fails. Each .kicad_mod and .kicad_pcb of the
// clones is parsed too (kicad/mod_parser.js), and ErgoCai Curved's wire harness tables are made (harness.js).
// GOLDEN_STL_DIR=<dir> also writes each config's case STLs there (the last config's win), to look at.
// ERGOGEN_ENTRY=<file> runs ergogen from that file instead of src/ergogen.js: the bundle (dist/ergogen.js), say.

const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const {execFileSync} = require('child_process')

const root = path.join(__dirname, '..', '..')
const home = os.homedir()
const repos = {
    'shiqi-614/ErgoCaiLib': process.env.ERGOCAI_LIB || path.join(home, 'Development', 'ErgoCaiLib'),
    'shiqi-614/ErgoCai.modules': process.env.ERGOCAI_MODULES || path.join(home, 'Development', 'ErgoCai.modules'),
}
const gui = process.env.ERGOGEN_GUI || path.join(home, 'Development', 'ergogen-gui')
const snapshots = path.join(__dirname, 'snapshots')

// --- GitHub, answered from the local clones ---

const git = (repo, ...args) => execFileSync('git', ['-C', repos[repo], ...args], {maxBuffer: 1 << 28})
const clone = name => {
    const repo = Object.keys(repos).find(r => r.toLowerCase() === name.replace(/\/+$/, '').toLowerCase())
    if (!repo) throw new Error(`no local clone for ${name}`)
    return repo
}
const answer = url => {
    let m = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/commits\/main/)
    if (m) return git(clone(m[1]), 'rev-parse', 'HEAD').toString().trim()
    m = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/git\/trees\//)
    if (m) {
        const tree = git(clone(m[1]), 'ls-tree', '-r', 'HEAD').toString().trim().split('\n').map(line => {
            const [meta, file] = line.split('\t')
            const [, type, sha] = meta.split(' ')
            return {path: file, type, sha}
        })
        return {truncated: false, tree}
    }
    m = url.match(/^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\/[^/]+\/(.+)$/)
    if (m) return git(clone(m[1]), 'show', `HEAD:${decodeURIComponent(m[2])}`).toString()
    throw new Error(`unexpected request ${url}`)
}
// every copy of axios ergogen's modules load
for (const from of ['src', 'src/kicad']) {
    const axios = require(require.resolve('axios', {paths: [path.join(root, from)]}))
    axios.get = async url => ({data: answer(url)})
}
// the caches keep nothing between runs
global.localStorage = undefined

// --- the configs ---

// ergogen-gui's examples, by their file: each config is the text of the module's template literal
const EXAMPLES = ['ErgoCai', 'RowStaggerSplit', 'ErgoCaiCurved']

const configs = () => {
    // the examples as committed: a change someone is still making to one is not this run's business
    const list = EXAMPLES.map(name => {
        const ts = execFileSync('git', ['-C', gui, 'show', `HEAD:src/examples/${name}.ts`]).toString()
        // the literal read as JavaScript reads it (its \\, \` and \$)
        return {name, text: new Function(`return ${ts.slice(ts.indexOf('`'), ts.lastIndexOf('`') + 1)}`)()}
    })
    const walk = dir => fs.readdirSync(dir, {withFileTypes: true}).forEach(e => {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) walk(full)
        else if (/\.ya?ml$/.test(e.name)) list.push({name: path.relative(path.join(root, 'test'), full), text: fs.readFileSync(full, 'utf8')})
    })
    walk(path.join(root, 'test'))
    return list
}

// --- a summary that stays the same when the results do ---

const sha = data => crypto.createHash('sha256').update(data).digest('hex').slice(0, 16)
const summary = value => {
    if (value === null || value === undefined) return value
    if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 1e6) / 1e6 : String(value)
    if (typeof value === 'string') return value.length > 160 ? `sha:${sha(value)}:${value.length}` : value
    if (value instanceof Uint8Array || Buffer.isBuffer(value)) return `bytes:${sha(Buffer.from(value))}:${value.length}`
    if (typeof value === 'function') return 'function'
    if (Array.isArray(value)) return value.map(summary)
    if (typeof value === 'object') {
        const out = {}
        for (const key of Object.keys(value).sort()) out[key] = summary(value[key])
        return out
    }
    return value
}

// as ergogen-gui hands a config over: the sections it knows, each at least empty
const asTheGuiDoes = text => {
    let config
    try { config = require('js-yaml').load(text) } catch (e) { return text }
    if (!config || typeof config !== 'object' || !config.points) return text
    const sections = ['points', 'units', 'variables', 'outlines', 'pcbs', 'cases', 'assemblies']
    return {...Object.fromEntries(sections.map(k => [k, {...config[k]}])), is_preview: true, raw: text}
}

// ErgoCai Curved's harness tables: each half's lines led to its carrier's sockets, from their chains' ends and from
// their nearest boards, each wire leaving its socket's plug where the plug ends (10.3 mm out, 3.25 mm up), with 60 mm
// of service length; and the lines' chains alone
const HARNESS = {ErgoCaiCurved: {
    curved_right: {pa_rows: '^row', pa_cols: '^col'},
    curved_left: {pa_rows_left: '^row', pa_cols_left: '^col'},
}}
const tables = (results, pcbs) => {
    const {harness, markdown} = require(path.join(root, 'src', 'harness.js'))
    const made = {}
    const table = (name, pcb, spec) => {
        try { made[name] = markdown(pcb, harness(results, pcb, {lines: '^(row|col)', at: '^idc_', ...spec})).split('\n') }
        catch (e) { made[name] = {failed: String(e && e.message || e)} }
    }
    for (const [pcb, leads] of Object.entries(pcbs)) {
        const exit = Object.fromEntries(Object.keys(leads).map(connector => [connector, [0, 10.3, 3.25]]))
        for (const lead_from of ['end', 'nearest']) table(`${pcb} ${lead_from}`, pcb, {leads, exit, lead_from, service: 60})
        table(`${pcb} chains`, pcb, {})
    }
    return made
}

const run = async ({name, text}) => {
    const ergogen = require(path.join(root, process.env.ERGOGEN_ENTRY || path.join('src', 'ergogen.js')))
    const log = console.log, error = console.error
    console.log = () => {}
    // GOLDEN_VERBOSE=1 keeps what ergogen logs as an error (a footprint it could not place, say)
    if (!process.env.GOLDEN_VERBOSE) console.error = () => {}
    try {
        const results = await ergogen.process(asTheGuiDoes(text), true, () => {}, {tolerant: true})
        // GOLDEN_STL_DIR=<dir> writes the cases' STLs there too, to look at
        if (process.env.GOLDEN_STL_DIR && results.cases) {
            fs.mkdirSync(process.env.GOLDEN_STL_DIR, {recursive: true})
            for (const [name, made] of Object.entries(results.cases)) {
                if (made.stl) fs.writeFileSync(path.join(process.env.GOLDEN_STL_DIR, `${name}.stl`), made.stl)
            }
        }
        if (HARNESS[name]) results.harness = tables(results, HARNESS[name])
        // what is made, not how it was asked for
        delete results.raw
        delete results.config
        delete results.canonical
        return summary(results)
    } catch (e) {
        return {failed: String(e && e.message || e)}
    } finally {
        console.log = log
        console.error = error
    }
}

// Each .kicad_mod and .kicad_pcb of the clones, as kicad/mod_parser.js reads it: {"<repo>/<file>": the sha of its
// JSON, in the order the keys are made and with what is undefined kept}
const libraries = () => {
    const {parseContent} = require(path.join(root, 'src', 'kicad', 'mod_parser.js'))
    const json = value => JSON.stringify(value, (key, v) => v === undefined ? '(undefined)' : v)
    const parsed = {}
    for (const repo of Object.keys(repos)) {
        for (const file of git(repo, 'ls-tree', '-r', '--name-only', 'HEAD').toString().split('\n').filter(f => /\.kicad_(mod|pcb)$/.test(f))) {
            try { parsed[`${repo}/${file}`] = sha(json(parseContent(git(repo, 'show', `HEAD:${file}`).toString()))) }
            catch (e) { parsed[`${repo}/${file}`] = {failed: String(e && e.message || e)} }
        }
    }
    return parsed
}

// the first few places two summaries differ
const differences = (a, b, at = '', out = []) => {
    if (out.length >= 12) return out
    if (JSON.stringify(a) === JSON.stringify(b)) return out
    if (a && b && typeof a === 'object' && typeof b === 'object') {
        for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[key], b[key], `${at}.${key}`, out)
    } else out.push(`${at}: ${JSON.stringify(a)?.slice(0, 100)} → ${JSON.stringify(b)?.slice(0, 100)}`)
    return out
}

const main = async () => {
    const mode = process.argv[2]
    if (!['--save', '--check'].includes(mode)) throw new Error('usage: node test/golden/run.js --save | --check')
    fs.mkdirSync(snapshots, {recursive: true})
    let differ = 0
    for (const config of [...configs(), {name: 'libraries'}]) {
        const file = path.join(snapshots, config.name.replace(/[\/\\]/g, '__') + '.json')
        const now = config.text === undefined ? libraries() : await run(config)
        if (mode === '--save') {
            fs.writeFileSync(file, JSON.stringify(now, null, 1))
            console.log(`saved ${config.name}${now.failed ? ` (fails: ${now.failed.slice(0, 80)})` : ''}`)
            continue
        }
        const before = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
        const found = before ? differences(before, now) : ['no saved summary']
        if (found.length) {
            differ++
            console.log(`✗ ${config.name}\n    ${found.join('\n    ')}`)
        } else console.log(`✓ ${config.name}`)
    }
    if (mode === '--check') {
        console.log(differ ? `\n${differ} differ` : '\nall the same')
        process.exit(differ ? 1 : 0)
    }
}

main().catch(e => { console.error(e); process.exit(1) })
