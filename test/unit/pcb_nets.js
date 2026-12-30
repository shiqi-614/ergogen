const {_internals: {padNets, placeEntry}} = require('../../src/pcbs')
const {_internals: {collectParts}} = require('../../src/kicad/preview_pcb')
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
