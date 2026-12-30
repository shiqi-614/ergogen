const {_internals: {padNets, placeEntry}} = require('../../src/pcbs')
const {_internals: {collectParts, readModuleBoard}} = require('../../src/kicad/preview_pcb')
const {placeFootprint} = require('../../src/kicad/place_footprint')
const sx = require('../../src/kicad/sexpr')
const Point = require('../../src/point')

const key = (name, meta = {}) => {
    const p = new Point(0, 0, 0)
    p.meta = {name, index: 1, row_name: 'bottom', column_name: 'pinky', ...meta}
    return p
}

describe('Pad nets', function() {

    it('names each pad\'s net for the point, a template over its metadata', function() {
        padNets({1: '{{row_net}}', 2: 'GND', 3: '{{column_net}}_{{name}}', 4: 7}, key('k'), 'p')
            .should.deep.equal({'1': 'bottom', '2': 'GND', '3': 'pinky_k', '4': '7'})
    })

    it('takes the matrix\'s nets as KicadGen does: row_net / column_net if set, else the names', function() {
        padNets({1: '{{row_net}}', 2: '{{column_net}}'}, key('k', {row_net: 'r9', column_net: 'c9'}), 'p')
            .should.deep.equal({'1': 'r9', '2': 'c9'})
    })

    it('leaves an entry without nets as it was, and refuses a name that comes out empty or is not one', function() {
        ;(padNets(undefined, key('k'), 'p') === undefined).should.be.true
        ;(() => padNets({1: '{{nope}}'}, key('k'), 'p')).should.throw('names no net on point "k"')
        ;(() => padNets({1: ['GND']}, key('k'), 'p')).should.throw('should be a net\'s name')
        ;(() => padNets(['GND'], key('k'), 'p')).should.throw('should be an object')
    })

    it('places the nets with each point, and keeps them off a switch\'s and a diode\'s pads', function() {
        const points = {a: key('a', {row_name: 'r0'}), b: key('b', {row_name: 'r1', index: 2})}
        const placed = placeEntry('idc', {what: 'idc', where: true, nets: {1: '{{row_net}}'}}, 'pcbs.p.footprints.idc', points, {})
        placed.map(p => [p.key, p.entry.nets]).should.deep.equal([['idc', {'1': 'r0'}], ['idc_2', {'1': 'r1'}]])
        placeEntry('mount', {what: 'm', where: 'a'}, 'pcbs.p.footprints.mount', points, {})[0].entry.should.not.have.property('nets')
        for (const name of ['key', 'diode_1u'])
            (() => placeEntry(name, {what: 'x', where: true, nets: {1: 'x'}}, `pcbs.p.footprints.${name}`, points, {}))
                .should.throw('take their nets from the matrix')
    })

    it('puts the preview\'s footprints outside the schematic on their entry\'s nets, every pad of a number', function() {
        const point = key('k')
        const parts = collectParts({footprints: {
            key: {config: {what: 'sw'}, point},
            idc_row: {config: {what: 'idc'}, point, nets: {'1': 'bottom', '2': 'GND'}},
            mount: {config: {what: 'm'}, point},
        }})
        const idc = parts.find(p => p.reference === 'idc_row')
        idc.pins.should.deep.equal({'1': [{name: 'bottom', pinfunction: '', pintype: 'passive'}],
            '2': [{name: 'GND', pinfunction: '', pintype: 'passive'}]})
        ;(parts.find(p => p.reference === 'mount').pins === undefined).should.be.true
        parts.find(p => p.reference === 'SW1').pins['2'][0].name.should.equal('bottom')
        const mod = sx.parse('(footprint "idc" (layer "F.Cu") (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu"))' +
            ' (pad "1" smd rect (at 2 0) (size 1 1) (layers "F.Cu")) (pad "2" smd rect (at 4 0) (size 1 1) (layers "F.Cu")))')[0]
        const nets = []
        const code = name => (nets.includes(name) ? 0 : nets.push(name), nets.indexOf(name) + 1)
        const placed = placeFootprint(mod, {name: 'idc', x: 0, y: 0, r: 0, back: false, reference: 'idc_row',
            uuid: '00000000-0000-4000-8000-000000000001', pins: idc.pins, code})
        sx.children(placed, 'pad').map(pad => sx.str(sx.child(pad, 'net')[2])).should.deep.equal(['bottom', 'bottom', 'GND'])
    })
})

describe('Module labels', function() {
    const font = ref => sx.child(sx.child(sx.child(ref, 'effects'), 'font'), 'thickness')[1]
    const reference = placed => placed.find(c => sx.head(c) === 'property' && sx.str(c[1]) === 'Reference')

    it('reads where a module board puts each reference: in its footprint\'s frame, the angle to its, shown or not', function() {
        const board = sx.parse('(kicad_pcb (version 20241229) (net 0 "") (net 1 "GND")' +
            ' (footprint "L:sw" (layer "B.Cu") (at 10 -5 30)' +
            '  (property "Reference" "C1" (at 3.5 0.5 120) (layer "B.SilkS") (hide yes) (effects (font (size 1 1) (thickness 0.15))))' +
            '  (pad "1" smd rect (at 1 0 30) (size 1 1) (layers "B.Cu") (net 1 "GND")))' +
            ' (footprint "L:led" (layer "F.Cu") (at 0 0)' +
            '  (property "Reference" "D1" (at 0 -1.4) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))))')
        const read = readModuleBoard(board)
        read.labels.should.deep.equal({C1: {x: 3.5, y: 0.5, angle: 90, hide: true}, D1: {x: 0, y: -1.4, angle: 0, hide: false}})
        read.pins.C1['1'][0].name.should.equal('GND')
    })

    it('puts a module\'s reference where its board has it, hidden or shown as there, in the library\'s font', function() {
        const mod = sx.parse('(footprint "sw" (layer "F.Cu")' +
            ' (property "Reference" "REF**" (at 0 -1.4 0) (layer "F.SilkS") (hide yes) (effects (font (size 1 1) (thickness 0.17))))' +
            ' (pad "1" smd rect (at 1 0) (size 1 1) (layers "F.Cu")))')[0]
        const place = label => reference(placeFootprint(mod, {name: 'sw', x: 50, y: 40, r: 120, back: true, reference: 'C1',
            uuid: '00000000-0000-4000-8000-000000000001', label}))
        const hidden = place({x: 3.5, y: 0.5, angle: 90, hide: true})
        sx.child(hidden, 'at').should.deep.equal(['at', '3.5', '0.5', '210'])
        sx.children(hidden, 'hide').should.deep.equal([['hide', 'yes']])
        sx.str(sx.child(hidden, 'layer')[1]).should.equal('B.SilkS')
        font(hidden).should.equal('0.17')
        sx.child(sx.child(hidden, 'effects'), 'justify').should.deep.equal(['justify', 'mirror'])
        const shown = place({x: 3.5, y: 0.5, angle: 90, hide: false})
        sx.children(shown, 'hide').should.deep.equal([])
        // without one, the library's: flipped to the back and turned with the footprint
        sx.child(place(undefined), 'at').should.deep.equal(['at', '0', '1.4', '300'])
        const old = sx.parse('(footprint "sw" (layer "F.Cu") (fp_text reference "REF**" (at 0 -1.4) (layer "F.SilkS") hide' +
            ' (effects (font (size 1 1) (thickness 0.15)))))')[0]
        const placed = placeFootprint(old, {name: 'sw', x: 0, y: 0, r: 0, back: false, reference: 'C1',
            uuid: '00000000-0000-4000-8000-000000000001', label: {x: 1, y: 2, angle: 0, hide: false}})
        const text = placed.find(c => sx.head(c) === 'fp_text')
        text.includes('hide').should.be.false
        sx.child(text, 'at').should.deep.equal(['at', '1', '2', '0'])
    })
})

describe('KicadGen points', function() {
    it('gives KicadGen the points the switches are on, not a point with other footprints only', function() {
        const {pcbPoints} = require('../../src/ergogen')
        const points = {a: key('a'), b: key('b'), stick: key('stick'), c: key('c')}
        const pcb = {footprints: {keys1: {point: points.a}, keys2: {point: points.b}, diodes: {point: points.a},
            stick_pa: {point: points.stick}}}
        Object.keys(pcbPoints(points, pcb)).should.deep.equal(['a', 'b'])
        Object.keys(pcbPoints(points, {footprints: {stick_pa: {point: points.stick}}})).should.deep.equal(['a', 'b', 'stick', 'c'])
    })
})
