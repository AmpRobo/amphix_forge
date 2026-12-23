import { describe, expect, it } from 'vitest'
import { normalizeUri } from '../shared/modelUri'

describe('robot model files', () => {
  // The bridge names files the same way (`normalizeRelative` in robot_model.cpp).
  it('resolves relative references inside a URI', () => {
    expect(normalizeUri('package://bot/meshes/body.obj')).toBe('package://bot/meshes/body.obj')
    expect(normalizeUri(' package://bot/meshes/../textures/./skin.png ')).toBe('package://bot/textures/skin.png')
    expect(normalizeUri('file:///opt/robot//meshes/a.stl')).toBe('file:///opt/robot/meshes/a.stl')
    expect(normalizeUri('relative/a.stl')).toBe('relative/a.stl')
  })
})
