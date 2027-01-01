const ergogen = require('../../src/ergogen')
const manifold = require('../../src/manifold')
const curve = require('../../src/curve')

// a binary STL as a solid (its corners merged where they are the same), for its volume, extent and parts
const solidOf = (wasm, stl) => {
    const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength)
    const ids = new Map(), verts = [], tris = []
    for (let i = 0; i < view.getUint32(80, true); i++) for (let k = 0; k < 3; k++) {
        const p = [0, 1, 2].map(a => view.getFloat32(84 + 50 * i + 12 + 12 * k + 4 * a, true))
        const key = p.join(',')
        if (!ids.has(key)) {
            ids.set(key, verts.length / 3)
            verts.push(...p)
        }
        tris.push(ids.get(key))
    }
    return new wasm.Manifold(new wasm.Mesh({numProp: 3, vertProperties: new Float32Array(verts), triVerts: new Uint32Array(tris)}))
}

// a footprint with the switch's 14 mm courtyard, served as GitHub would (stubbed)
const KEY_MOD = `(footprint "key" (layer "F.Cu")
  (fp_rect (start -7 -7) (end 7 7) (stroke (width 0.05) (type default)) (fill no) (layer "F.CrtYd"))
)`
// a module board with two parts, U1 at its origin and J1 10 mm right of it (as KiCad writes it: the parser finds the
// footprints at the top level after the layers, and their properties as a list)
const CTRL_PCB = `(kicad_pcb
\t(version 20241229)
\t(layers
\t\t(0 "F.Cu" signal)
\t)
\t(footprint "curved:key"
\t\t(layer "F.Cu")
\t\t(at 0 0)
\t\t(property "Reference" "U1"
\t\t\t(at 0 0 0)
\t\t)
\t\t(property "Value" "U1"
\t\t\t(at 0 0 0)
\t\t)
\t)
\t(footprint "curved:key"
\t\t(layer "F.Cu")
\t\t(at 10 0)
\t\t(property "Reference" "J1"
\t\t\t(at 0 0 0)
\t\t)
\t\t(property "Value" "J1"
\t\t\t(at 0 0 0)
\t\t)
\t)
)`
const stubGithub = () => {
    // every copy of axios ergogen's modules load (one, unless they resolve it apart)
    const copies = new Set(['src', 'src/kicad'].map(from => require(require.resolve('axios', {paths: [require('path').join(__dirname, '..', '..', from)]}))))
    for (const axios of copies) {
        sinon.stub(axios, 'get').callsFake(async url => {
            if (/\/commits\/main/.test(url)) return {data: 'c'.repeat(40)}
            if (/\/git\/trees\//.test(url)) return {data: {truncated: false, tree: [{path: 'key.kicad_mod', type: 'blob', sha: 'd'.repeat(40)}]}}
            if (/raw\.githubusercontent\.com\/.*key\.kicad_mod$/.test(url)) return {data: KEY_MOD}
            if (/raw\.githubusercontent\.com\/.*ctrl\.kicad_pcb$/.test(url)) return {data: CTRL_PCB}
            throw new Error(`unexpected request ${url}`)
        })
    }
}

describe('Cases, curved', function() {

    this.timeout(20000)
    let wasm
    before(async function() {
        wasm = await manifold.load()
    })
    beforeEach(stubGithub)

    // a 2 by 2 bowl, its home key 20 over the floor, mirrored 60 on; a shell round each half and a floor under it
    const config = (cases, extra = {}) => ({
        points: {
            zones: {matrix: {
                columns: {a: {}, b: {}},
                rows: {r0: {}, r1: {}},
                curve: {home: 'r0', column: 15, row: 5, z: 20, tent: 10},
            }},
            mirror: {ref: 'matrix_b_r0', distance: 60},
        },
        outlines: {keys: [{what: 'rectangle', where: true, size: [14, 14]}]},
        cases,
        ...extra,
    })
    const shell = {what: 'shell', name: '/^matrix_/', web: 4, wall: 2, out: 3, drop: 8}
    const made = async (cases, extra) => {
        const results = await ergogen.process(config(cases, extra), true)
        ;(results.errors || {}).should.deep.equal({})
        return results
    }

    it('makes a shell of plates, web and walls: one closed solid, standing on the floor', async function() {
        const {cases} = await made({right: [shell]})
        const solid = solidOf(wasm, cases.right.stl)
        solid.decompose().length.should.equal(1)
        solid.volume().should.be.above(4 * 19 * 19 * 3)
        const {min, max} = solid.boundingBox()
        min[2].should.be.closeTo(0, 1e-3)
        max[2].should.be.above(20)
        // the walls make a closed ring where it stands
        solid.slice(0.5).toPolygons().length.should.equal(2)
    })

    it('puts a floor under it, the outline of where it stands filled', async function() {
        const {cases} = await made({right: [shell], right_floor: [{what: 'floor', name: 'right', thickness: 3}]})
        const floor = solidOf(wasm, cases.right_floor.stl)
        const {min, max} = floor.boundingBox()
        min[2].should.be.closeTo(-3, 1e-3)
        max[2].should.be.closeTo(0, 1e-3)
        // all of the shell's footprint, not only its walls' ring
        const ring = solidOf(wasm, cases.right.stl).slice(0.5).area()
        ;(floor.volume() / 3).should.be.above(3 * ring)
    })

    it('puts the floor under an opening at the bottom of a wall too', async function() {
        // a slot 6 wide and 5 high through the front wall, from the floor up (the front wall's middle: x 9.5)
        const outlines = {keys: [{what: 'rectangle', where: true, size: [14, 14]}], slot: [{what: 'rectangle', where: {shift: [9.5, -25]}, size: [6, 30]}]}
        const slot = {what: 'outline', name: 'slot', extrude: 5, shift: [0, 0, -0.1], operation: 'subtract'}
        const floor = {what: 'floor', name: 'right', thickness: 3}
        const plain = await made({right: [shell], right_floor: [floor]})
        const slotted = await made({right: [shell, slot], right_floor: [floor]}, {outlines})
        const [shellPlain, shellSlotted] = [plain, slotted].map(r => solidOf(wasm, r.cases.right.stl))
        // the slot is through the wall: the ring where it stands is open
        ;(shellPlain.volume() - shellSlotted.volume()).should.be.above(6 * 4.9 * 2 - 1)
        shellSlotted.slice(0.5).toPolygons().length.should.equal(1)
        // and the floor is the same
        const [a, b] = [plain, slotted].map(r => solidOf(wasm, r.cases.right_floor.stl).volume())
        b.should.be.closeTo(a, 1)
    })

    it('cuts each folded outline region and footprint at its key, with the key', async function() {
        const plain = solidOf(wasm, (await made({right: [shell]})).cases.right.stl).volume()
        const hole = {fold: true, extrude: 10, shift: [0, 0, -5], operation: 'subtract'}
        const byOutline = await made({right: [shell, {what: 'outline', name: 'keys', ...hole}]})
        ;(plain - solidOf(wasm, byOutline.cases.right.stl).volume()).should.be.closeTo(4 * 14 * 14 * 3, 1)
        const pcbs = {right: {outlines: {main: {outline: 'keys'}}, footprints: {keys: {what: {github: {repo: 'test/curved', file: 'key.kicad_mod'}}, where: '/^matrix_/'}}}}
        const byFootprint = await made({right: [shell, {what: 'pcb', name: '/^right\\.footprints\\.keys/', layers: ['F.CrtYd'], ...hole}]}, {pcbs})
        ;(plain - solidOf(wasm, byFootprint.cases.right.stl).volume()).should.be.closeTo(4 * 14 * 14 * 3, 1)
    })

    // what the branches of buildCase made at 132310d, as the sha256 of each case's STL and of its parts' JSON: each folded
    // outline region and footprint with its key (fold: true), an outline folded with a point (fold: <point>; with
    // upright: true only moved to it and turned about z; its rotate not taken either way), a floor inset, each mirrored
    it('makes what it made of fold: true, fold: <point>, upright and a floor\'s inset, mirrored too', async function() {
        const sha = data => require('crypto').createHash('sha256').update(data).digest('hex').slice(0, 16)
        const hole = {fold: true, extrude: 10, shift: [0, 0, -5], operation: 'subtract'}
        const post = {what: 'outline', name: 'post', extrude: 3, shift: [1, 2, -4], rotate: [0, 0, 10]}
        const {cases} = await made({
            right: [shell, {what: 'outline', name: 'keys', ...hole}, {what: 'pcb', name: '/^right\\.footprints\\.keys/', layers: ['F.CrtYd'], ...hole}],
            right_posts: [shell, {...post, fold: 'matrix_a_r0'}, {...post, fold: 'matrix_b_r1', upright: true}],
            right_floor: [{what: 'floor', name: 'right', thickness: 2, inset: 1.5}],
            left: {mirror: {from: 'right'}},
            left_posts: {mirror: {from: 'right_posts'}},
            left_floor: {mirror: {from: 'right_floor'}},
        }, {
            outlines: {keys: [{what: 'rectangle', where: true, size: [14, 14]}], post: [{what: 'circle', where: 'matrix_a_r0', radius: 2}]},
            pcbs: {
                right: {outlines: {main: {outline: 'keys'}}, footprints: {keys: {what: {github: {repo: 'test/curved', file: 'key.kicad_mod'}}, where: '/^matrix_/'}}},
                left: {mirror: {from: 'right'}},
            },
        })
        Object.fromEntries(Object.entries(cases).map(([name, made]) => [name, [sha(made.stl), sha(JSON.stringify(made.parts))]]))
            .should.deep.equal({
                right: ['c5baa27af7a7a62c', 'd57411a41d734016'],
                right_posts: ['c00528a77ac386bf', '42f0db40733da1f3'],
                right_floor: ['295c9937dd3bd73a', '02439955882b665b'],
                left: ['434756053e7b0ed2', '0b3bc399e5f41ce1'],
                left_posts: ['f67ef49334899f01', '42dab4dcb4ffa569'],
                left_floor: ['4e2ade5ee7e99a45', 'c4ca4dd21f16cc52'],
            })
    })

    it('mirrors a curved case with the other half\'s keys', async function() {
        const {cases} = await made({right: [shell], left: {mirror: {from: 'right'}}})
        const [right, left] = [solidOf(wasm, cases.right.stl), solidOf(wasm, cases.left.stl)]
        left.volume().should.be.closeTo(right.volume(), right.volume() * 1e-4)
        const [r, l] = [right.boundingBox(), left.boundingBox()]
        ;(l.max[0] - l.min[0]).should.be.closeTo(r.max[0] - r.min[0], 1e-3)
        // on the other side of the mirror's axis, clear of the right half
        l.min[0].should.be.above(r.max[0])
        l.max[2].should.be.closeTo(r.max[2], 1e-3)
    })

    it('takes a key\'s own out and drop for the walls along its plate (key.shell)', async function() {
        const own = config({right: [shell]})
        own.points.zones.matrix.columns.a = {key: {shell: {out: 0}}}
        const results = await ergogen.process(own, true)
        ;(results.errors || {}).should.deep.equal({})
        const [plain, tight] = [(await made({right: [shell]})).cases.right.stl, results.cases.right.stl].map(stl => solidOf(wasm, stl))
        tight.decompose().length.should.equal(1)
        const [p, t] = [plain.boundingBox(), tight.boundingBox()]
        // column a's outer wall straight down from its plates' edge, out 0 instead of 3; column b's as it was
        ;(t.min[0] - p.min[0]).should.be.within(2, 3.5)
        t.max[0].should.be.closeTo(p.max[0], 1e-3)
        t.min[2].should.be.closeTo(0, 1e-3)
        own.points.zones.matrix.columns.a = {key: {shell: {wall: 1}}}
        await ergogen.process(own, true).should.be.rejectedWith(/Unexpected key "wall" within field "points.matrix_a_r0.shell"/)
    })

    it('joins walls closer than twice close, seen from above, from the floor up as high as they stand (close)', async function() {
        // two level keys 30 apart: their plates 12 apart, past the web's reach (twice 4), their walls' faces 1.8 apart
        const two = close => ({
            points: {zones: {matrix: {columns: {a: {}, b: {key: {spread: 30}}}, rows: {r0: {}}, curve: {z: 20}}}},
            cases: {right: [{...shell, close}], right_floor: [{what: 'floor', name: 'right'}]},
        })
        const results = []
        for (const close of [0, 0.85, 1.25]) results.push(await ergogen.process(two(close), true))
        const [apart, near, joined] = results.map(r => solidOf(wasm, r.cases.right.stl))
        apart.decompose().length.should.equal(2)
        near.decompose().length.should.equal(2)
        joined.decompose().length.should.equal(1)
        // the walls' faces stand straight up to 12 (out 3 and down 8 from the plates' tops at 20): filled up to there,
        // the two rings one there; over it, where the walls lean away from each other, apart
        apart.slice(6).toPolygons().length.should.equal(4)
        joined.slice(6).toPolygons().length.should.equal(3)
        joined.slice(16).toPolygons().length.should.equal(4)
        ;(joined.volume() - apart.volume()).should.be.within(1.8 * 28 * 11, 1.8 * 32 * 13)
        // and the floor under it is one plate
        results.map(r => solidOf(wasm, r.cases.right_floor.stl).decompose().length).should.deep.equal([2, 2, 1])
    })

    it('says what a folded part cannot take', async function() {
        const results = await ergogen.process(config({right: [shell, {what: 'outline', name: 'keys', fold: true, rotate: [0, 0, 5], extrude: 1}]}), true, () => {}, {tolerant: true})
        Object.values(results.errors).join(' ').should.match(/rotate/)
        await ergogen.process(config({right: [{...shell, plate: 'thick'}]}), true).should.be.rejected
    })

    it('says which fields a part of each kind takes, the first it does not take in the order they are checked', async function() {
        const refused = {
            'Unexpected key "colour" within field "cases.right.0"!': {name: 'keys', colour: 'red'},
            'Field "cases.right.0.what" should be one of [outline, case, pcb, shell, floor]!': {what: 'nope', name: 'keys'},
            'Field "cases.right.0.fold" is not for a part that is what: floor!': {what: 'floor', name: 'x', plate: 2, fold: true},
            'Field "cases.right.0.plate" is not for a part that is what: outline!': {name: 'keys', plate: 3},
            'Field "cases.right.0.upright" is not for a part that is what: pcb!': {what: 'pcb', name: 'x', upright: true},
            'Field "cases.right.0.fold" should be of type boolean!': {what: 'pcb', name: 'x', fold: 'matrix_a_r0'},
            'Field "cases.right.0.fold" should be true or a point\'s name!': {name: 'keys', fold: 5},
            'Field "cases.right.0.upright" needs fold: <point>!': {name: 'keys', upright: true},
            'Field "cases.right.0.upright" should be of type boolean!': {name: 'keys', fold: 'matrix_a_r0', upright: 'yes'},
        }
        for (const [message, part] of Object.entries(refused)) await ergogen.process(config({right: [part]}), true).should.be.rejectedWith(message)
    })

    it('folds an assembly\'s pcb with its keys: every footprint\'s place and fold', async function() {
        const pcbs = {right: {outlines: {main: {outline: 'keys'}}, footprints: {keys: {what: {github: {repo: 'test/curved', file: 'key.kicad_mod'}}, where: '/^matrix_/'}}}}
        const results = await made({right: [shell]}, {pcbs, assemblies: {curved: {stack: [{name: 'right', z: 0}], pcb: {name: 'right', fold: -5}}}})
        const {pcb} = results.assemblies.curved
        pcb.should.include({name: 'right', fold: -5, thickness: 1.6})
        pcb.folds.length.should.equal(4)
        const key = results.points.matrix_b_r0
        const found = pcb.folds.find(f => Math.hypot(f.x - key.x, f.y - key.y) < 1e-6)
        found.fold.should.deep.equal(curve.foldOf(key))
    })

    it('moves a module or footprint with a fold of its own by just that, the mirrored pcb\'s the mirrored way', async function() {
        const key = {what: {github: {repo: 'test/curved', file: 'key.kicad_mod'}}}
        const pcbs = {
            right: {
                outlines: {main: {outline: 'keys'}},
                footprints: {
                    keys: {...key, where: '/^matrix_/'},
                    // placed by a folded key, 40 left of it, but lying flat: 3 right, 20 back and 5 up from there
                    pad: {...key, where: {ref: 'matrix_a_r0', shift: [-40, 0]}, fold: [3, 20, 5]},
                },
                modules: {ctrl: {what: {github: {repo: 'test/curved', file: 'ctrl.kicad_pcb'}}, where: {ref: 'matrix_a_r0', shift: [-40, -20]}, fold: [3, 20, 'lift']}},
            },
            left: {mirror: {from: 'right'}},
        }
        const pad = {what: 'pcb', name: '/^right\\.footprints\\.pad/', layers: ['F.CrtYd'], fold: true, extrude: 2}
        const results = await made({right: [shell, pad]}, {units: {lift: 5}, pcbs,
            assemblies: {curved: {stack: [{name: 'right', z: 0}], pcb: {name: 'right', fold: -5}}}})
        const move = curve.translation([3, 20, 5])
        const {right, left} = results.pcbs
        right.footprints.pad.point.meta.fold.should.deep.equal(move)
        Object.values(right.modules.ctrl.footprints).map(f => f.point.meta.fold).should.deep.equal([move, move])
        const back = curve.translation([-3, 20, 5])
        left.footprints.pad.point.meta.fold.should.deep.equal(back)
        left.modules.ctrl.footprints.J1.point.meta.fold.should.deep.equal(back)
        // the key it is placed by keeps its own fold
        results.points.matrix_a_r0.meta.fold.should.not.deep.equal(move)
        // the case's cut of it goes there, apart from the shell
        const solid = solidOf(wasm, results.cases.right.stl)
        const pieces = solid.decompose().map(p => p.boundingBox()).sort((p, q) => p.min[0] - q.min[0])
        pieces.length.should.equal(2)
        pieces[0].min.map(v => +v.toFixed(3)).should.deep.equal([-44, 13, 5])
        pieces[0].max.map(v => +v.toFixed(3)).should.deep.equal([-30, 27, 7])
        // and the assembly folds the module's footprints by it too
        const moved = results.assemblies.curved.pcb.folds.filter(f => JSON.stringify(f.fold) === JSON.stringify(move))
        moved.length.should.equal(3)
    })
})
