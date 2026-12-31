const http = require('http')

// The server reads a JSON body up to JSON_BODY_LIMIT, 1mb when it is not set (body-parser's own limit is 100kb), and
// answers a bigger one 413
describe('Server', function() {

    // the server's app as it is made with JSON_BODY_LIMIT set to limit, or not set for undefined
    const appWith = limit => {
        const was = process.env.JSON_BODY_LIMIT
        if (limit === undefined) delete process.env.JSON_BODY_LIMIT
        else process.env.JSON_BODY_LIMIT = limit
        delete require.cache[require.resolve('../../src/server')]
        try {
            return require('../../src/server')
        } finally {
            if (was === undefined) delete process.env.JSON_BODY_LIMIT
            else process.env.JSON_BODY_LIMIT = was
        }
    }

    // the status of a request the page could send, on a port of this machine: one key, and size bytes of config text
    const statusFor = async (app, size) => {
        const body = JSON.stringify({points: {zones: {matrix: {}}}, is_preview: true, raw: 'x'.repeat(size)})
        const server = http.createServer(app)
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
        try {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ergogen`,
                {method: 'POST', headers: {'Content-Type': 'application/json'}, body})
            return response.status
        } finally {
            server.close()
        }
    }

    // ergogen logs its steps, express the 413
    beforeEach(function() {
        sinon.stub(console, 'log')
        sinon.stub(console, 'error')
    })

    it('reads a body over 100kb', async function() {
        const status = await statusFor(appWith(undefined), 150 * 1024)
        status.should.equal(201)
    })

    it('answers a body over 1mb with 413', async function() {
        const status = await statusFor(appWith(undefined), 1024 * 1024)
        status.should.equal(413)
    })

    it('takes the limit from JSON_BODY_LIMIT', async function() {
        const app = appWith('200kb')
        const under = await statusFor(app, 150 * 1024)
        under.should.equal(201)
        const over = await statusFor(app, 250 * 1024)
        over.should.equal(413)
    })
})
