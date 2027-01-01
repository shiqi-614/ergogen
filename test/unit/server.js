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

    // the answer to a request with the config, on a port of this machine: its status and its text
    const answerTo = async (app, config) => {
        const server = http.createServer(app)
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
        try {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ergogen`,
                {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(config)})
            return {status: response.status, text: await response.text()}
        } finally {
            server.close()
        }
    }

    // a request the page could send: one key, and size bytes of config text
    const pageConfig = size => ({points: {zones: {matrix: {}}}, is_preview: true, raw: 'x'.repeat(size)})
    const statusFor = async (app, size) => (await answerTo(app, pageConfig(size))).status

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

    // such a key would put $extends on every object of the process, and every request after it would fail
    it('answers a key through __proto__, constructor or prototype with 400, and the next request as before', async function() {
        const app = appWith(undefined)
        for (const [key, part] of [['__proto__.$extends', '__proto__'], ['constructor.prototype.$extends', 'constructor'],
            ['prototype.$extends', 'prototype']]) {
            const refused = await answerTo(app, {...pageConfig(1), [key]: 'nothing'})
            refused.status.should.equal(400)
            JSON.parse(refused.text).should.deep.equal({success: false, error: {
                message: `Key "${key}" can't be used: "${part}" would reach past the config, into what every object shares!`,
                argumentName: key, argumentValue: part}})
        }
        should.equal(({}).$extends, undefined)
        const next = await statusFor(app, 1)
        next.should.equal(201)
    })
})
