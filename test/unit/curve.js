const ergogen = require('../../src/ergogen')
const curve = require('../../src/curve')

// where a key's keycap top is (cap over its plate's top) in 3D, and its plate's normal
const capTop = (point, cap = 12) => curve.apply(curve.frame(point), [0, 0, cap])
const normal = point => curve.turn(curve.frame(point), [0, 0, 1])
const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
const angle = (u, v) => Math.acos(Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2])) * 180 / Math.PI

describe('Curve', function() {

    // two columns of three keys (19 apart), bent about the middle row and the first column
    const zone = (curved, extra = {}) => ({
        columns: {a: {}, b: {}},
        rows: {r0: {}, r1: {}, r2: {}},
        curve: {home: 'r1', column: 15, row: 5, center: 'a', ...curved},
        ...extra,
    })
    const points = async (matrix, extra = {}) => (await ergogen.processBasic({points: {zones: {matrix}, ...extra}}, true)).points

    it('keeps the keycap tops a pitch apart down a column, the plates turned by column degrees', async function() {
        const p = await points(zone({}))
        distance(capTop(p.matrix_a_r0), capTop(p.matrix_a_r1)).should.be.closeTo(19, 1e-9)
        distance(capTop(p.matrix_a_r1), capTop(p.matrix_a_r2)).should.be.closeTo(19, 1e-9)
        angle(normal(p.matrix_a_r0), normal(p.matrix_a_r1)).should.be.closeTo(15, 1e-9)
        // the far keys face back toward the home row: their plates' normals lean toward it
        normal(p.matrix_a_r0)[1].should.be.above(0)
        normal(p.matrix_a_r2)[1].should.be.below(0)
        // below the plates they open up: the plates' bottoms are farther apart than the keycap tops
        const bottom = point => curve.apply(curve.frame(point), [0, 0, -3])
        distance(bottom(p.matrix_a_r0), bottom(p.matrix_a_r1)).should.be.above(19)
    })

    it('turns the columns by row degrees about the center column', async function() {
        const p = await points(zone({}))
        angle(normal(p.matrix_a_r1), normal(p.matrix_b_r1)).should.be.closeTo(5, 1e-9)
        distance(capTop(p.matrix_a_r1), capTop(p.matrix_b_r1)).should.be.closeTo(19, 1e-9)
    })

    it('leaves the center column\'s home key flat, at z over the floor, and tents and tilts about it', async function() {
        const flat = (await points(zone({z: 30}))).matrix_a_r1
        curve.apply(curve.foldOf(flat), [flat.x, flat.y, 0]).should.deep.equal([flat.x, flat.y, 30])
        const tented = (await points(zone({z: 30, tent: 10, tilt: 5}))).matrix_a_r1
        curve.apply(curve.foldOf(tented), [tented.x, tented.y, 0])[2].should.be.closeTo(30, 1e-9)
        angle(normal(tented), [0, 0, 1]).should.be.above(10)
    })

    it('takes a column\'s own angle, lift and roll', async function() {
        const p = await points(zone({}, {columns: {a: {}, b: {curve: {column: 0, lift: 4, roll: 10}}}}))
        angle(normal(p.matrix_b_r0), normal(p.matrix_b_r1)).should.be.closeTo(0, 1e-9)
        const lifted = (await points(zone({row: 0}, {columns: {a: {}, b: {curve: {lift: 4}}}}))).matrix_b_r1
        curve.apply(curve.foldOf(lifted), [lifted.x, lifted.y, 0])[2].should.be.closeTo(4, 1e-9)
    })

    it('carries the folds along when the zone is turned and mirrored', async function() {
        const plain = await points(zone({}))
        const turned = await points(zone({}, {rotate: 30}))
        distance(capTop(turned.matrix_a_r0), capTop(turned.matrix_b_r2))
            .should.be.closeTo(distance(capTop(plain.matrix_a_r0), capTop(plain.matrix_b_r2)), 1e-6)
        capTop(turned.matrix_b_r2)[2].should.be.closeTo(capTop(plain.matrix_b_r2)[2], 1e-6)
        const mirrored = await points(zone({}), {mirror: {ref: 'matrix_b_r1', distance: 40}})
        const sums = ['a_r0', 'a_r2', 'b_r0', 'b_r2'].map(k => {
            const [p, q] = [capTop(mirrored[`matrix_${k}`]), capTop(mirrored[`mirror_matrix_${k}`])]
            p[1].should.be.closeTo(q[1], 1e-6)
            p[2].should.be.closeTo(q[2], 1e-6)
            return p[0] + q[0]
        })
        sums.forEach(s => s.should.be.closeTo(sums[0], 1e-6))
    })

    it('says which keys it does not know', async function() {
        await points(zone({colum: 15})).should.be.rejectedWith(/colum/)
        await points(zone({center: 'c'})).should.be.rejectedWith(/no column/)
    })

    it('has rigid transforms that invert, mirrors too', function() {
        const M = curve.chain(curve.translation([1, 2, 3]), curve.rotation([0, 1, 0], 30, [5, 0, 0]), curve.mirror(7))
        const back = curve.multiply(curve.invert(M), M)
        back.forEach((v, i) => v.should.be.closeTo(curve.identity()[i], 1e-12))
    })
})
