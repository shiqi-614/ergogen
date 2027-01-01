const Cache = require('../../src/kicad/cache')

// The stores of what ergogen fetches from GitHub (kicad/cache.js): an entry lasts its time to live; Cache.forget drops
// a repo's files from every store; in a browser each store is kept in localStorage under a key of its own, written a
// second after the last change, or when the page goes away.
describe('Cache', function() {

    it('keeps an entry for its time to live, and an expired one goes on any read', function() {
        const clock = sinon.useFakeTimers({now: 1000, toFake: ['Date']})
        const cache = new Cache('test_ttl', 100)
        cache.set('k', 1).should.equal(cache)
        clock.tick(99)
        cache.has('k').should.equal(true)
        cache.get('k').should.equal(1)
        clock.tick(1)
        cache.has('k').should.equal(false)
        cache.delete('k').should.equal(false)
        cache.set('k', 2)
        clock.tick(100)
        expect(cache.get('k')).to.equal(undefined)
        cache.delete('k').should.equal(false)
        cache.set('k', 3)
        cache.delete('k').should.equal(true)
        expect(cache.get('k')).to.equal(undefined)
    })

    it('forgets files of a repo in every store, the ones named or all, keys with a doubled slash too', function() {
        const [one, two] = [new Cache('test_forget_1'), new Cache('test_forget_2')]
        for (const cache of [one, two]) for (const key of ['test-forget/r/a', 'test-forget/r//b', 'test-forget/r/c', 'test-forget/rr/a']) cache.set(key, key)
        Cache.forget('test-forget/r', ['a', 'b'])
        for (const cache of [one, two]) ['a', '/b', 'c'].map(f => cache.has(`test-forget/r/${f}`)).should.deep.equal([false, false, true])
        Cache.forget('test-forget/r', null)
        for (const cache of [one, two]) ['r/c', 'rr/a'].map(f => cache.has(`test-forget/${f}`)).should.deep.equal([false, true])
    })

    it('in a browser, keeps each store in localStorage: read when made, written a second after a change or when the page goes', function() {
        const clock = sinon.useFakeTimers({now: 1000, toFake: ['Date', 'setTimeout', 'clearTimeout']})
        const stored = {ergocai_cache_store: '{}', ergocai_cache_test_browser: JSON.stringify({old: {value: 1, expire: 1000}, good: {value: 2, expire: 2500}})}
        const listeners = {}
        global.window = {addEventListener: (event, listener) => (listeners[event] = listeners[event] || []).push(listener)}
        global.document = {}
        const storage = Object.getOwnPropertyDescriptor(global, 'localStorage')
        Object.defineProperty(global, 'localStorage', {configurable: true, value:
            {getItem: key => stored[key] ?? null, setItem: (key, value) => { stored[key] = value }, removeItem: key => { delete stored[key] }}})
        try {
            const cache = new Cache('test_browser', 10000)
            // the store every cache once shared is gone, and the expired entry is written away at once
            Object.keys(stored).should.deep.equal(['ergocai_cache_test_browser'])
            JSON.parse(stored.ergocai_cache_test_browser).should.deep.equal({good: {value: 2, expire: 2500}})
            cache.get('good').should.equal(2)
            cache.set('new', 3)
            clock.tick(999)
            JSON.parse(stored.ergocai_cache_test_browser).should.not.have.property('new')
            clock.tick(1)
            JSON.parse(stored.ergocai_cache_test_browser).should.have.property('new')
            // an entry that expires is dropped as it is read, and written away a second later, or as the page goes
            clock.tick(500)
            cache.has('good').should.equal(false)
            listeners.pagehide.forEach(listener => listener())
            Object.keys(JSON.parse(stored.ergocai_cache_test_browser)).should.deep.equal(['new'])
            expect(cache.get('new')).to.equal(3)
        } finally {
            delete global.window
            delete global.document
            if (storage) Object.defineProperty(global, 'localStorage', storage)
            else delete global.localStorage
            clock.restore()
        }
    })
})
