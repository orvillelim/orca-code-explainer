import assert from 'node:assert/strict'
import test from 'node:test'
import { fitDiagram } from '../src/panel/walkthrough.ts'

/** A drawn diagram 400×200 at its natural size; `attributes` records what fitDiagram set. */
function fakeSvg() {
  const attributes = new Map()
  return {
    attributes,
    viewBox: { baseVal: { width: 400, height: 200 } },
    style: {},
    setAttribute: (name, value) => attributes.set(name, value)
  }
}

const AREA_STYLE = {
  paddingLeft: '8px', paddingRight: '8px', paddingTop: '8px', paddingBottom: '8px', maxHeight: '316px'
}

function withStyle(t, style) {
  const before = globalThis.getComputedStyle
  globalThis.getComputedStyle = () => style
  t.after(() => { globalThis.getComputedStyle = before })
}

test('a diagram is scaled to fit its area, never above its natural size', (t) => {
  withStyle(t, AREA_STYLE)
  const svg = fakeSvg()
  fitDiagram({ isConnected: true, clientWidth: 316 }, svg)
  // 300 wide inside the padding: 0.75 of 400.
  assert.equal(svg.attributes.get('width'), '300')
  assert.equal(svg.attributes.get('height'), '150')
  const roomy = fakeSvg()
  fitDiagram({ isConnected: true, clientWidth: 1000 }, roomy)
  assert.equal(roomy.attributes.get('width'), '400')
})

// Regression: the ResizeObserver still fired for a diagram the redrawn transcript had dropped.
// Its computed style was empty, so Chrome logged `<svg> attribute width: Expected length, "NaN"`.
test('a diagram no longer on the page, or one that measures nothing, is left alone', (t) => {
  withStyle(t, { paddingLeft: '', paddingRight: '', paddingTop: '', paddingBottom: '', maxHeight: '' })
  const detached = fakeSvg()
  fitDiagram({ isConnected: false, clientWidth: 0 }, detached)
  assert.equal(detached.attributes.size, 0)
  const unstyled = fakeSvg()
  fitDiagram({ isConnected: true, clientWidth: 316 }, unstyled)
  assert.equal(unstyled.attributes.size, 0)
})

test('a hidden area, 0 wide, keeps the last fit', (t) => {
  withStyle(t, AREA_STYLE)
  const svg = fakeSvg()
  fitDiagram({ isConnected: true, clientWidth: 0 }, svg)
  assert.equal(svg.attributes.size, 0)
})
