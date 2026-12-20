const {_internals: {shortestPath, assign, route, pinsOf}} = require('../../src/harness')

// the same "random" numbers every run
const random = (seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647)(42)
const point = () => [random() * 100, random() * 100, random() * 20]
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
const permutations = xs => xs.length
    ? xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map(rest => [x, ...rest]))
    : [[]]
const range = n => [...Array(n).keys()]

describe('Harness', function() {

    it('finds the shortest path through every board that ends nearest its pin', function() {
        for (let n = 1; n <= 6; n++) for (let trial = 0; trial < 5; trial++) {
            const at = range(n).map(point), pin = point()
            const d = (i, j) => dist(at[i], at[j]), end = i => dist(at[i], pin)
            const lengthOf = order => order.slice(1).reduce((s, j, k) => s + d(order[k], j), 0) + end(order[n - 1])
            const best = Math.min(...permutations(range(n)).map(lengthOf))
            const {length, order} = shortestPath(n, d, end)
            length.should.be.closeTo(best, 1e-9)
            order.slice().sort().should.deep.equal(range(n))
            lengthOf(order).should.be.closeTo(length, 1e-9)
        }
    })

    it('gives each line its own pin, with the least total', function() {
        for (let k = 1; k <= 6; k++) for (let n = 1; n <= k; n++) {
            const cost = range(n).map(() => range(k).map(() => random() * 100))
            const best = Math.min(...permutations(range(k)).map(p => range(n).reduce((s, i) => s + cost[i][p[i]], 0)))
            const of = assign(cost)
            new Set(of).size.should.equal(n)
            range(n).reduce((s, i) => s + cost[i][of[i]], 0).should.be.closeTo(best, 1e-9)
        }
    })

    // every way to give n lines distinct pins out of k
    const pinnings = (n, k) => n ? pinnings(n - 1, k).flatMap(p => range(k).filter(j => !p.includes(j)).map(j => [...p, j])) : [[]]
    const pathOf = (ps, order) => order.slice(1).reduce((s, j, k) => s + dist(ps[order[k]], ps[j]), 0)
    const check = (from, best) => {
        for (let k = 1; k <= 3; k++) for (let n = 1; n <= k; n++) for (let trial = 0; trial < 3; trial++) {
            const at = range(n).map(() => range(1 + Math.floor(random() * 4)).map(point)), pins = range(k).map(point)
            const got = route(at, pins, from)
            new Set(got.map(r => r.pin)).size.should.equal(n)
            got.forEach((r, i) => {
                r.order.slice().sort().should.deep.equal(range(at[i].length))
                r.lead.should.be.closeTo(dist(at[i][r.board], pins[r.pin]), 1e-9)
            })
            const total = got.reduce((s, r, i) => s + pathOf(at[i], r.order) + r.lead, 0)
            const least = Math.min(...pinnings(n, k).map(p => range(n).reduce((s, i) => s + best(at[i], pins[p[i]]), 0)))
            total.should.be.closeTo(least, 1e-9)
            got.forEach((r, i) => from === 'end'
                ? r.board.should.equal(r.order[r.order.length - 1])
                : r.lead.should.be.closeTo(Math.min(...at[i].map(q => dist(q, pins[r.pin]))), 1e-9))
        }
    }

    it('leads each line from its chain\'s end, by default', function() {
        check('end', (ps, pin) => Math.min(...permutations(range(ps.length))
            .map(order => pathOf(ps, order) + dist(ps[order[order.length - 1]], pin))))
        const at = [[[0, 0, 0], [10, 0, 0]]], pins = [[4, 0, 0]]
        route(at, pins).should.deep.equal(route(at, pins, 'end'))
    })

    it('leads each line from its board nearest the pin, its chain free at both ends', function() {
        check('nearest', (ps, pin) => Math.min(...permutations(range(ps.length)).map(order => pathOf(ps, order)))
            + Math.min(...ps.map(q => dist(q, pin))))
        // a chain of three in a row, its pin next to the middle board: the lead leaves the middle, the chain stays
        const r = route([[[0, 0, 0], [10, 0, 0], [20, 0, 0]]], [[10, 5, 0]], 'nearest')[0]
        r.board.should.equal(1)
        r.lead.should.be.closeTo(5, 1e-9)
        ;[r.order, r.order.slice().reverse()].map(o => o.join()).should.include('0,1,2')
    })

    it('refuses a lead_from it does not know', function() {
        (() => route([[[0, 0, 0]]], [[1, 0, 0]], 'middle')).should.throw('lead_from "middle"')
    })

    it('takes a connector\'s numbered pads as its pins, one each, in order, and not its mounting pads', function() {
        // a side-entry SMD socket's two mounting pads (KiCad's "MP"), a pin of two pads, a pad with no number
        const pads = ['2', 'MP', '1', '', '1', 'MP', '10'].map((num, i) => ({num, i}))
        pinsOf(pads).map(p => [p.num, p.i]).should.deep.equal([['1', 2], ['2', 0], ['10', 6]])
    })
})
