const path = require('path')
const http = require('http')
const ergogen = require('../../src/ergogen')

// a footprint with the switch's 14 mm courtyard, served as GitHub would (stubbed)
const KEY_MOD = `(footprint "key"
  (fp_rect (start -7 -7) (end 7 7) (stroke (width 0.05) (type default)) (fill no) (layer "F.CrtYd"))
)`

// two keys and their mirror, a board on each half
const config = {
    points: {zones: {matrix: {columns: {a: {}, b: {}}, rows: {home: {}}}}, mirror: {ref: 'matrix_b_home', distance: 40}},
    outlines: {board: [{what: 'rectangle', where: true, size: [18, 18]}]},
    pcbs: {
        right: {outlines: {main: {outline: 'board'}}, footprints: {keys: {what: {github: {repo: 'test/kicadgen', file: 'key.kicad_mod'}}, where: '/^matrix_/'}}},
        left: {mirror: {from: 'right'}},
    },
    is_preview: false,
    raw: 'the config as typed',
}

// A Generate sends kicadgen, for each pcb, the points it draws the matrix from, the pcb's name, the config's text and
// that pcb but its preview board: not the rest of the results, which went whole before (every pcb's preview board,
// the zips made before)
describe('KiCad projects', function() {

    this.timeout(20000)
    const sent = []
    beforeEach(function() {
        sent.length = 0
        // every copy of axios ergogen's modules load (one, unless they resolve it apart)
        const copies = new Set(['src', 'src/kicad'].map(from => require(require.resolve('axios', {paths: [path.join(__dirname, '..', '..', from)]}))))
        for (const axios of copies) {
            sinon.stub(axios, 'get').callsFake(async url => {
                if (/\/commits\/main/.test(url)) return {data: 'c'.repeat(40)}
                if (/\/git\/trees\//.test(url)) return {data: {truncated: false, tree: [{path: 'key.kicad_mod', type: 'blob', sha: 'd'.repeat(40)}]}}
                if (/raw\.githubusercontent\.com\/.*key\.kicad_mod$/.test(url)) return {data: KEY_MOD}
                throw new Error(`unexpected request ${url}`)
            })
            // kicadgen: a zip of the pcb's name
            sinon.stub(axios, 'post').callsFake(async (url, data) => {
                sent.push(JSON.parse(JSON.stringify(data)))
                return {data: Buffer.from(`zip of ${data.pcb.name}`)}
            })
        }
        sinon.stub(console, 'log')
    })

    it('sends kicadgen each pcb but its preview board, with the points and the config text', async function() {
        const results = await ergogen.process(config, true, () => {}, {skip: ['cases']})
        sent.map(input => input.pcb).should.deep.equal([{name: 'right'}, {name: 'left'}])
        for (const input of sent) {
            const name = input.pcb.name
            Object.keys(input).should.have.members(['points', 'pcb', 'results'])
            Object.keys(input.results).should.have.members(['raw', 'pcbs'])
            input.results.raw.should.equal('the config as typed')
            Object.keys(input.results.pcbs).should.deep.equal([name])
            // the pcb as made, but its preview board
            results.pcbs[name].preview.kicad_pcb.should.be.a('string')
            const {preview, ...pcb} = results.pcbs[name]
            input.results.pcbs[name].should.deep.equal(JSON.parse(JSON.stringify(pcb)))
            // each half's two keys (the mirrored ones named as the others)
            Object.keys(input.points).should.have.members(['matrix_a_home', 'matrix_b_home'])
        }
        results.kicad.should.deep.equal({
            right: Buffer.from('zip of right').toString('base64'),
            left: Buffer.from('zip of left').toString('base64'),
        })
    })
})

// A Generate on the server, with a kicadgen of this test's own on a loopback port: a pcb it makes no project for is
// noted in the reply's results.errors as kicad.<pcb>, with why (what it said, or that it did not answer), and the
// pcbs after it are still asked for; the reply is still 201, with everything else
describe('KiCad projects from a kicadgen that fails', function() {

    this.timeout(20000)
    const stage = require('../../src/stage_configs')
    const was = {...stage}
    // what the fake kicadgen was asked for, by pcb name
    const asked = []
    let kicadgen = null

    // a kicadgen whose answer to a pcb is answer(name, res); one that never answers leaves res alone
    const fakeKicadgen = async answer => {
        kicadgen = http.createServer((req, res) => {
            let body = ''
            req.on('data', chunk => body += chunk)
            req.on('end', () => {
                const name = JSON.parse(body).pcb.name
                asked.push(name)
                answer(name, res)
            })
        })
        await new Promise(resolve => kicadgen.listen(0, '127.0.0.1', resolve))
        stage.KICADGEN_API_URL = `http://127.0.0.1:${kicadgen.address().port}/generate`
    }
    const zip = (res, name) => res.writeHead(200, {'Content-Type': 'application/zip'}).end(`zip of ${name}`)

    // the server's reply to a Generate of config, on a loopback port: its status and results
    const generate = async () => {
        delete require.cache[require.resolve('../../src/server')]
        const server = http.createServer(require('../../src/server'))
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
        try {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ergogen`,
                {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(config)})
            return {status: response.status, results: (await response.json()).results}
        } finally {
            server.close()
        }
    }

    // the footprint from (stubbed) GitHub; ergogen logs its steps, and a pcb without its project
    beforeEach(function() {
        asked.length = 0
        const copies = new Set(['src', 'src/kicad'].map(from => require(require.resolve('axios', {paths: [path.join(__dirname, '..', '..', from)]}))))
        for (const axios of copies) {
            sinon.stub(axios, 'get').callsFake(async url => {
                if (/\/commits\/main/.test(url)) return {data: 'c'.repeat(40)}
                if (/\/git\/trees\//.test(url)) return {data: {truncated: false, tree: [{path: 'key.kicad_mod', type: 'blob', sha: 'd'.repeat(40)}]}}
                if (/raw\.githubusercontent\.com\/.*key\.kicad_mod$/.test(url)) return {data: KEY_MOD}
                throw new Error(`unexpected request ${url}`)
            })
        }
        sinon.stub(console, 'log')
        sinon.stub(console, 'error')
    })
    afterEach(async function() {
        Object.assign(stage, was)
        if (kicadgen) {
            kicadgen.closeAllConnections()
            await new Promise(resolve => kicadgen.close(resolve))
            kicadgen = null
        }
    })

    it('makes the next pcb after one kicadgen answers 400 for, and says what kicadgen said', async function() {
        const why = "Duplicate row_net 'home' and column_net 'pinky' found in 'matrix_a_home' and '['matrix_b_home']'"
        await fakeKicadgen((name, res) => name === 'right'
            ? res.writeHead(400, {'Content-Type': 'application/json'}).end(JSON.stringify({error: 'An error occurred', details: why}))
            : zip(res, name))
        const {status, results} = await generate()
        status.should.equal(201)
        asked.should.deep.equal(['right', 'left'])
        results.kicad.should.deep.equal({left: Buffer.from('zip of left').toString('base64')})
        results.errors.should.deep.equal({'kicad.right': `KicadGen answered 400: ${why}`})
        // the rest of the Generate is there
        Object.keys(results.pcbs).should.have.members(['right', 'left'])
        results.outlines.should.have.property('board')
        console.error.calledWith(`No KiCad project for right: KicadGen answered 400: ${why}`).should.be.true
    })

    it('says what an error page kicadgen answers with says, its tags left out', async function() {
        // what Flask answers for an error its route does not catch
        const page = '<!doctype html>\n<html lang=en>\n<title>500 Internal Server Error</title>\n<h1>Internal Server Error</h1>\n'
            + '<p>The server encountered an internal error and was unable to complete your request.</p>\n'
        await fakeKicadgen((name, res) => name === 'left'
            ? res.writeHead(500, {'Content-Type': 'text/html'}).end(page)
            : zip(res, name))
        const {status, results} = await generate()
        status.should.equal(201)
        Object.keys(results.kicad).should.deep.equal(['right'])
        results.errors['kicad.left'].should.equal('KicadGen answered 500: 500 Internal Server Error Internal Server Error '
            + 'The server encountered an internal error and was unable to complete your request.')
    })

    it('says kicadgen did not answer when nothing listens where it should', async function() {
        // a port that was free a moment ago
        const probe = http.createServer()
        await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
        stage.KICADGEN_API_URL = `http://127.0.0.1:${probe.address().port}/generate`
        await new Promise(resolve => probe.close(resolve))
        const {status, results} = await generate()
        status.should.equal(201)
        results.kicad.should.deep.equal({})
        results.errors.should.deep.equal({
            'kicad.right': 'KicadGen did not answer (ECONNREFUSED)',
            'kicad.left': 'KicadGen did not answer (ECONNREFUSED)',
        })
        results.outlines.should.have.property('board')
    })

    it('gives up on a pcb kicadgen takes too long for, and goes on with the next', async function() {
        stage.KICADGEN_TIMEOUT_MS = 300
        // the right pcb's answer never comes
        await fakeKicadgen((name, res) => name === 'right' ? null : zip(res, name))
        const {status, results} = await generate()
        status.should.equal(201)
        asked.should.deep.equal(['right', 'left'])
        results.kicad.should.deep.equal({left: Buffer.from('zip of left').toString('base64')})
        results.errors.should.deep.equal({'kicad.right': 'KicadGen did not answer within 0.3 s'})
    })

    it('has no errors in a reply whose projects were all made', async function() {
        await fakeKicadgen((name, res) => zip(res, name))
        const {status, results} = await generate()
        status.should.equal(201)
        Object.keys(results.kicad).should.deep.equal(['right', 'left'])
        should.not.exist(results.errors)
    })
})
