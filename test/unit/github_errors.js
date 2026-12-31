const http = require('http')
const path = require('path')
const ergogen = require('../../src/ergogen')

// What a download from GitHub that fails says (kicad/github_fetcher.js): which file of which repo, at which commit, and
// why. In a preview (tolerant) the pcb that needs the file is left out with that under its name; the server answers it
// with the status its kind has and the same words. GitHub is a server of the test's own on a loopback port: ergogen's
// requests to api.github.com and raw.githubusercontent.com go there (axios.get stubbed to change only the host), so the
// answers and errors are axios's own. Each test has repos of its own: ergogen keeps what it learnt of a repo.
describe('GitHub errors', function() {

    this.timeout(20000)

    const HEAD = '1234567' + 'a'.repeat(33)
    // a module board with nothing on it
    const EMPTY_BOARD = '(kicad_pcb (version 20241229) (layers (0 "F.Cu" signal)))'

    // the fake GitHub: answer(kind, repo, rest, req) gives {status, headers, body} for the API ('api', rest being
    // "commits/main" or "git/trees/<sha>") and for a file ('raw', rest being "<ref>/<file>")
    let github, port, closedPort
    const answer = {}
    before(async function() {
        github = http.createServer((req, res) => {
            const m = /^\/(api|raw)\/(?:repos\/)?([^/]+\/[^/]+)\/(.+)$/.exec(req.url.split('?')[0])
            const reply = (m && answer.of && answer.of(m[1], m[2], decodeURIComponent(m[3]), req)) || {status: 404, body: '404: Not Found'}
            res.writeHead(reply.status, {'Content-Type': 'text/plain', ...reply.headers})
            res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body))
        })
        await new Promise(resolve => github.listen(0, '127.0.0.1', resolve))
        port = github.address().port
        // a port nothing listens on
        const probe = http.createServer()
        await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
        closedPort = probe.address().port
        await new Promise(resolve => probe.close(resolve))
    })
    after(() => github.close())

    // ergogen's GitHub requests to the fake one; files to the port nothing listens on when unreachable is set, and
    // failing as a connection that timed out does when late is
    let unreachable, late
    beforeEach(function() {
        unreachable = false
        late = false
        answer.of = null
        sinon.stub(console, 'log')
        sinon.stub(console, 'warn')
        sinon.stub(console, 'error')
        const copies = new Set(['src', 'src/kicad'].map(from => require(require.resolve('axios', {paths: [path.join(__dirname, '..', '..', from)]}))))
        for (const axios of copies) {
            const get = axios.get
            sinon.stub(axios, 'get').callsFake((url, ...rest) => late && url.startsWith('https://raw.githubusercontent.com/')
                ? Promise.reject(Object.assign(new Error('connect ETIMEDOUT 192.0.2.1:443'), {code: 'ETIMEDOUT'}))
                : get.call(axios, url
                .replace('https://api.github.com/', `http://127.0.0.1:${port}/api/`)
                .replace('https://raw.githubusercontent.com/', `http://127.0.0.1:${unreachable ? closedPort : port}/raw/`), ...rest))
        }
    })

    // a GitHub that has repo at HEAD with files ({path: text}); the rest of its answers from more (the same arguments)
    const serves = (repo, files, more = () => null) => {
        answer.of = (kind, name, rest, req) => {
            const special = more(kind, name, rest, req)
            if (special) return special
            if (name !== repo) return null
            if (kind === 'api' && rest === 'commits/main') return {status: 200, body: HEAD}
            if (kind === 'api' && rest.startsWith('git/trees/')) return {status: 200, body: {truncated: false,
                tree: Object.keys(files).map(p => ({path: p, type: 'blob', sha: 'b'.repeat(40)}))}}
            const file = kind === 'raw' && rest.startsWith(`${HEAD}/`) && rest.slice(HEAD.length + 1)
            if (file && files[file] !== undefined) return {status: 200, body: files[file]}
            return null
        }
    }

    // a key, and two pcbs: one with the module what names, one with nothing to fetch
    const config = (repo, file, extra = {}) => ({
        points: {zones: {matrix: {columns: {a: {}}, rows: {r0: {}}}}},
        outlines: {board: [{what: 'rectangle', where: true, size: [20, 20]}]},
        pcbs: {
            needs: {outlines: {main: {outline: 'board'}}, modules: {mcu: {what: {github: {repo, file}}, where: {ref: 'matrix_a_r0'}}}},
            plain: {outlines: {main: {outline: 'board'}}},
        },
        ...extra,
    })
    const preview = async (repo, file) => {
        const results = await ergogen.process(config(repo, file), true, () => {}, {tolerant: true, skip: ['cases']})
        // the other pcb is still made
        results.pcbs.should.have.property('plain')
        results.pcbs.should.not.have.property('needs')
        return results.errors['pcbs.needs']
    }

    // the server's answer to a Generate of the config
    const generate = async body => {
        delete require.cache[require.resolve('../../src/server')]
        const server = http.createServer(require('../../src/server'))
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
        try {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ergogen`,
                {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({...body, is_preview: false})})
            return {status: response.status, body: await response.json()}
        } finally {
            server.close()
        }
    }

    it('names the repo, the file and the commit when GitHub has no such file', async function() {
        serves('test-missing/modules', {})
        const why = await preview('test-missing/modules', 'mcu/gone/gone.kicad_pcb')
        why.should.equal('There is no file mcu/gone/gone.kicad_pcb in test-missing/modules (commit 1234567): it may have been removed or renamed')
    })

    it('says which status GitHub answered', async function() {
        serves('test-status/modules', {}, (kind, name) => kind === 'raw' && name === 'test-status/modules' && {status: 403, body: 'Forbidden'})
        const why = await preview('test-status/modules', 'mcu/x/x.kicad_pcb')
        why.should.equal('GitHub answered 403 to the download of mcu/x/x.kicad_pcb from test-status/modules (commit 1234567). Try again later.')
    })

    it('says that GitHub could not be reached', async function() {
        serves('test-unreachable/modules', {})
        unreachable = true
        const why = await preview('test-unreachable/modules', 'mcu/x/x.kicad_pcb')
        why.should.equal('Could not reach GitHub to download mcu/x/x.kicad_pcb from test-unreachable/modules (commit 1234567): ECONNREFUSED. Try again later.')
    })

    it('says that GitHub did not answer in time', async function() {
        serves('test-late/modules', {})
        late = true
        const why = await preview('test-late/modules', 'mcu/x/x.kicad_pcb')
        why.should.equal('GitHub did not answer in time to the download of mcu/x/x.kicad_pcb from test-late/modules (commit 1234567). Try again later.')
    })

    it('says the commit is the newest one seen when GitHub does not say which is the newest now', async function() {
        // ergogen sees the repo at HEAD, without the file
        serves('test-newer/modules', {'mcu/old/old.kicad_pcb': EMPTY_BOARD})
        ;(await ergogen.github.checkRepo('test-newer/modules')).should.equal(HEAD)
        // past the 5 minutes a check is good for, GitHub's API has had all its requests of the hour
        const clock = sinon.useFakeTimers({now: Date.now() + 6 * 60 * 1000, toFake: ['Date']})
        const reset = String(Math.floor(Date.now() / 1000) + 23 * 60)
        serves('test-newer/modules', {'mcu/old/old.kicad_pcb': EMPTY_BOARD}, kind => kind === 'api' && {status: 403,
            headers: {'X-RateLimit-Limit': '60', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': reset},
            body: {message: 'API rate limit exceeded'}})
        try {
            const why = await preview('test-newer/modules', 'mcu/new/new.kicad_pcb')
            why.should.equal('There is no file mcu/new/new.kicad_pcb in test-newer/modules at commit 1234567. That is the newest commit known here, '
                + 'as GitHub did not answer which one is the newest (it answers 60 requests an hour, and they are used up); '
                + 'the file may have been added since. Try again in 23 minutes.')
            console.warn.calledWithMatch(/^Can't check test-newer\/modules for changes \(GitHub: it answers 60 requests an hour, and they are used up; try again in 23 minutes\), using the cached files as of commit 1234567$/)
                .should.equal(true)
        } finally {
            clock.restore()
        }
    })

    it('says a minute when GitHub answers again within one', async function() {
        serves('test-minute/modules', {})
        ;(await ergogen.github.checkRepo('test-minute/modules')).should.equal(HEAD)
        const clock = sinon.useFakeTimers({now: Date.now() + 6 * 60 * 1000, toFake: ['Date']})
        const reset = String(Math.floor(Date.now() / 1000) + 30)
        serves('test-minute/modules', {}, kind => kind === 'api' && {status: 403,
            headers: {'X-RateLimit-Limit': '60', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': reset}, body: {message: 'API rate limit exceeded'}})
        try {
            const why = await preview('test-minute/modules', 'mcu/new/new.kicad_pcb')
            why.should.match(/\(it answers 60 requests an hour, and they are used up\); the file may have been added since\. Try again in a minute\.$/)
        } finally {
            clock.restore()
        }
    })

    it('says the branch when no commit is known', async function() {
        // GitHub's API does not answer, and nothing was learnt of the repo before: files come from main
        answer.of = (kind, name, rest) => kind === 'api' ? {status: 500, body: 'oops'}
            : rest.startsWith('main/') ? {status: 404, body: '404: Not Found'} : null
        const why = await preview('test-branch/modules', 'mcu/x/x.kicad_pcb')
        why.should.equal('There is no file mcu/x/x.kicad_pcb in test-branch/modules (branch main): it may have been removed or renamed')
        console.warn.calledWithMatch(/^Can't check test-branch\/modules for changes \(GitHub: it answered 500; try again later\), using the cached files$/).should.equal(true)
    })

    it('keeps the answer of GitHub on the error, and a footprint it has no file for is still a placeholder', async function() {
        serves('test-footprint/lib', {})
        const results = await ergogen.process({
            points: {zones: {matrix: {columns: {a: {}}, rows: {r0: {}}}}},
            outlines: {board: [{what: 'rectangle', where: true, size: [20, 20]}]},
            pcbs: {right: {outlines: {main: {outline: 'board'}},
                footprints: {knob: {what: {github: {repo: 'test-footprint/lib', file: 'knob.kicad_mod'}}, where: 'matrix_a_r0'}}}},
        }, true, () => {}, {tolerant: true, skip: ['cases']})
        results.errors.should.deep.equal({})
        results.pcbs.right.preview.kicad_pcb.should.include('knob (not found)')
        // and the error itself
        const {fetchFromGithub} = require('../../src/kicad/github_fetcher')
        const error = await fetchFromGithub({repo: 'test-footprint/lib', file: 'knob.kicad_mod'}).then(() => null, e => e)
        error.should.be.an.instanceof(Error)
        error.response.status.should.equal(404)
        error.github.should.deep.equal({kind: 'missing', repo: 'test-footprint/lib', file: 'knob.kicad_mod', commit: HEAD})
    })

    it('the server answers a file GitHub does not have with 400 and those words', async function() {
        serves('test-server-missing/modules', {})
        const answered = await generate(config('test-server-missing/modules', 'mcu/gone/gone.kicad_pcb'))
        answered.should.deep.equal({status: 400, body: {success: false, error: {
            message: 'There is no file mcu/gone/gone.kicad_pcb in test-server-missing/modules (commit 1234567): it may have been removed or renamed'}}})
    })

    it('the server answers a file GitHub did not give with 502 and those words', async function() {
        serves('test-server-status/modules', {}, (kind, name) => kind === 'raw' && name === 'test-server-status/modules' && {status: 403, body: 'Forbidden'})
        const refused = await generate(config('test-server-status/modules', 'mcu/x/x.kicad_pcb'))
        refused.should.deep.equal({status: 502, body: {success: false, error: {
            message: 'GitHub answered 403 to the download of mcu/x/x.kicad_pcb from test-server-status/modules (commit 1234567). Try again later.'}}})
        serves('test-server-unreachable/modules', {})
        unreachable = true
        const none = await generate(config('test-server-unreachable/modules', 'mcu/x/x.kicad_pcb'))
        none.should.deep.equal({status: 502, body: {success: false, error: {
            message: 'Could not reach GitHub to download mcu/x/x.kicad_pcb from test-server-unreachable/modules (commit 1234567): ECONNREFUSED. Try again later.'}}})
    })

    it('the server answers the other errors as before', async function() {
        // one of the config's, with its words
        const config = await generate({points: {zones: {matrix: {columns: {a: {}}, rows: {r0: {}}}}},
            outlines: {board: [{what: 'rectangle', where: true, size: [20, 20]}]},
            pcbs: {right: {outlines: {main: {outline: 'no_such_outline'}}}}})
        config.should.deep.equal({status: 400, body: {success: false, error: {message: 'Field "pcbs.right.outlines.main.outline" should be one of [board]!',
            argumentName: 'pcbs.right.outlines.main.outline', argumentValue: 'no_such_outline'}}})
        // any other, with none
        const other = await generate({outlines: {board: [{what: 'rectangle', where: true, size: [20, 20]}]}})
        other.should.deep.equal({status: 500, body: {success: false, error: {message: 'Internal server error'}}})
    })
})
