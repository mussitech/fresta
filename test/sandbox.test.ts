import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sandboxOffBy, type SwitchReader } from '../src/main/sandbox-rules.ts'

const started = (switches: Record<string, string>): SwitchReader => ({
  hasSwitch: (name) => name in switches,
  getSwitchValue: (name) => switches[name] ?? '',
})

void test('a feature that removes a wall is refused, however its entry is written', () => {
  const line = started({
    'disable-features': 'VaapiVideoDecoder, AudioServiceSandbox<Trial',
    'enable-features': 'NetworkServiceInProcess2<Trial.Group:key/value',
  })
  assert.deepEqual(sandboxOffBy(line), [
    'disable-features=AudioServiceSandbox',
    'enable-features=NetworkServiceInProcess2',
  ])
})

void test('the camera service inside the browser, and other processes seen, are refused', () => {
  const line = started({
    'enable-features': 'MacSandboxAllowRendererPidinfo,RunVideoCaptureServiceInBrowserProcess',
  })
  assert.deepEqual(sandboxOffBy(line), [
    'enable-features=MacSandboxAllowRendererPidinfo',
    'enable-features=RunVideoCaptureServiceInBrowserProcess',
  ])
})

void test('harmless features start normally', () => {
  const line = started({
    'enable-features': 'WaylandWindowDecorations,VaapiVideoDecoder:key/value',
    'disable-features': 'MediaRouter',
  })
  assert.deepEqual(sandboxOffBy(line), [])
})
