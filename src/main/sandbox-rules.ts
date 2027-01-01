/**
 * What on the command line takes a wall away from between web content and the computer, as read in
 * Chromium 156 (`sandbox/policy`, `content/public/common`, `content/browser`). No Electron here.
 *
 * Only what a switch changes: what Chromium or Electron leaves without a sandbox by itself, such as
 * the network process on Windows and Linux, is not a switch's fault. Not here either:
 * `--disable-setuid-sandbox`, `--disable-namespace-sandbox` and `--no-zygote`, which without
 * `--no-sandbox` do not start when they leave no sandbox, and `--disable-landlock-sandbox`, which
 * only Android reads.
 */
const SWITCHES = [
  // No sandbox, or web content and the GPU's work inside the browser process, which has none.
  'no-sandbox',
  'single-process',
  'in-process-gpu',
  // One kind of process, or one layer, is left without it.
  'disable-gpu-sandbox',
  'disable-webnn-compiler-sandbox',
  'no-zygote-sandbox',
  'disable-seccomp-filter-sandbox',
  // Linux: a sandboxed process can then be traced and read by others.
  'allow-sandbox-debugging',
  // Windows: a sandboxed process then loads DLLs that Microsoft did not sign.
  'allow-third-party-modules',
  // Runs the named program as, or in front of, a process. On Linux the renderers and utilities then
  // skip the zygote, which is what puts them in a sandbox.
  'browser-subprocess-path',
  'renderer-cmd-prefix',
  'utility-cmd-prefix',
  'gpu-launcher',
  'zygote-cmd-prefix',
]

/** Features that are a wall, or a part of one, and that `--disable-features` takes away. */
const FEATURES_THAT_PROTECT = [
  // Audio: its sandbox, and its own process instead of the browser's.
  'AudioServiceSandbox',
  'AudioServiceOutOfProcess',
  // Windows: protections of sandboxed processes.
  'WinSboxStrictHandleChecks',
  'WinSboxZeroAppShim',
  'SpeechRecognitionSandboxHardening',
  // macOS: the files the GPU process may reach.
  'MacSandboxRestrictGpuDarwinUserDirs',
]

/** Features that open a wall, and that `--enable-features` turns on. */
const FEATURES_THAT_EXPOSE = [
  // The network is read inside the browser process.
  'NetworkServiceInProcess2',
  // macOS: the network process may then make links to files.
  'MacSandboxAllowNetworkSymlinkCreation',
  // macOS: web content may then ask about other processes. Electron's patch, not in Chromium 156.
  'MacSandboxAllowRendererPidinfo',
  // The video of cameras is handled inside the browser process.
  'RunVideoCaptureServiceInBrowserProcess',
]

export interface SwitchReader {
  hasSwitch(name: string): boolean
  /** Of a repeated switch, the last one, which is the only one Chromium reads. */
  getSwitchValue(name: string): string
}

/**
 * The names in a feature list, as `base/feature_list.cc` reads them: split at commas, and each name
 * ends where its field trial starts. `--enable-features` also takes a group and parameters.
 */
function featureNames(line: SwitchReader, name: string, end: RegExp): string[] {
  return line
    .getSwitchValue(name)
    .split(',')
    .map((entry) => entry.trim().split(end, 1).join(''))
}

/** What turns the sandbox, or a part of it, off: switches without their `--`. */
export function sandboxOffBy(line: SwitchReader): string[] {
  const found = SWITCHES.filter((name) => line.hasSwitch(name))
  // Linux: the GPU process then goes on without the sandbox that failed to start.
  if (line.getSwitchValue('gpu-sandbox-failures-fatal') === 'no') {
    found.push('gpu-sandbox-failures-fatal=no')
  }
  for (const feature of featureNames(line, 'disable-features', /</)) {
    if (FEATURES_THAT_PROTECT.includes(feature)) found.push(`disable-features=${feature}`)
  }
  for (const feature of featureNames(line, 'enable-features', /[<.:]/)) {
    if (FEATURES_THAT_EXPOSE.includes(feature)) found.push(`enable-features=${feature}`)
  }
  return found
}
