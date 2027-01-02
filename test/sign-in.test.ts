import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Point } from '../src/main/agents/cursor-script.ts'
import type { Frame } from '../src/main/agents/page-frames.ts'
import type {
  LoginField,
  LoginStep,
  LoginView,
  NewPasswordView,
} from '../src/main/agents/page-script.ts'
import { signIn, type Hands, type LoginFrames } from '../src/main/agents/sign-in.ts'
import { isMfaLocation } from '../src/shared/mfa.ts'

const APP_ORIGIN = 'https://app.example.test'
const MFA_ORIGIN = 'https://mfa.example.test'

const isLoginField = (value: unknown): value is LoginField =>
  value === 'username' || value === 'password' || value === 'code'
const isLoginStep = (value: unknown): value is LoginStep =>
  isLoginField(value) || value === 'use-password'

function viewOf(overrides: Partial<LoginView> = {}): LoginView {
  return {
    origin: APP_ORIGIN,
    path: '/login',
    username: false,
    password: false,
    code: false,
    codePending: false,
    usePassword: false,
    alert: '',
    ...overrides,
  }
}

interface FakeFrameState {
  frame: Frame
  view: LoginView
  hasButton?: boolean
}

function makeHarness(
  initial: FakeFrameState[],
  onSubmit: (
    step: LoginStep,
    filled: Partial<Record<LoginField, string>>,
    state: { frames: FakeFrameState[]; now: () => number },
  ) => void,
) {
  let clock = 1_000
  const state = {
    frames: initial,
    now: () => clock,
  }
  const filled: Partial<Record<LoginField, string>> = {}
  const submitted: { step: LoginStep; filled: Partial<Record<LoginField, string>> }[] = []
  let activeStep: LoginStep | null = null

  function call(
    frame: Pick<Frame, 'id' | 'session'>,
    name: 'loginField',
    field: LoginField,
  ): Promise<Point | null>
  function call(
    frame: Pick<Frame, 'id' | 'session'>,
    name: 'fillLogin',
    origin: string,
    field: LoginField,
    value: string,
  ): Promise<boolean>
  function call(
    frame: Pick<Frame, 'id' | 'session'>,
    name: 'loginButton',
    step: LoginStep,
  ): Promise<Point | null>
  function call(
    frame: Pick<Frame, 'id' | 'session'>,
    name: 'newPasswordField',
    isChange: boolean,
  ): Promise<Point | null>
  function call(
    frame: Pick<Frame, 'id' | 'session'>,
    name: 'fillNewPassword',
    origin: string,
    isChange: boolean,
    current: string,
    fresh: string,
  ): Promise<boolean>
  function call(
    frame: Pick<Frame, 'id' | 'session'>,
    name: string,
    arg1?: unknown,
    arg2?: unknown,
    arg3?: unknown,
  ): Promise<unknown> {
    const target = state.frames.find((entry) => entry.frame.id === frame.id)
    if (name === 'fillLogin' && target) {
      if (target.view.origin !== arg1 || !isLoginField(arg2) || typeof arg3 !== 'string') {
        return Promise.resolve(false)
      }
      filled[arg2] = arg3
      return Promise.resolve(true)
    }
    if (name === 'loginButton' && target) {
      if (isLoginStep(arg1)) activeStep = arg1
      return Promise.resolve(target.hasButton === false ? null : { x: 10, y: 10 })
    }
    if (name === 'loginField') return Promise.resolve({ x: 5, y: 5 })
    return Promise.resolve(null)
  }

  function callEach(
    frames: Frame[],
    name: 'viewLogin',
  ): Promise<{ frame: Frame; result: LoginView }[]>
  function callEach(
    frames: Frame[],
    name: 'clearLogin',
  ): Promise<{ frame: Frame; result: undefined }[]>
  function callEach(
    frames: Frame[],
    name: 'viewNewPassword',
    isChange: boolean,
  ): Promise<{ frame: Frame; result: NewPasswordView | null }[]>
  function callEach(frames: Frame[], name: string): Promise<{ frame: Frame; result: unknown }[]> {
    if (name === 'viewLogin') {
      return Promise.resolve(
        frames.flatMap((frame) => {
          const match = state.frames.find((entry) => entry.frame.id === frame.id)
          return match ? [{ frame, result: match.view }] : []
        }),
      )
    }
    return Promise.resolve(frames.map((frame) => ({ frame, result: undefined })))
  }

  const frames: LoginFrames = {
    all: () => Promise.resolve(state.frames.map((entry) => entry.frame)),
    call,
    callEach,
    placeOf: () => Promise.resolve({ x: 0, y: 0 }),
    inPage: (_frame, point) => Promise.resolve(point),
  }

  const triggerSubmit = (): Promise<void> => {
    const step = activeStep ?? 'password'
    submitted.push({ step, filled: { ...filled } })
    onSubmit(step, { ...filled }, state)
    return Promise.resolve()
  }

  const hands: Hands = {
    frames,
    isWatched: () => false,
    isPaused: () => false,
    isGiven: () => false,
    isClosed: () => false,
    isLoading: () => false,
    pointAt: () => Promise.resolve(),
    clickAt: () => triggerSubmit(),
    press: () => triggerSubmit(),
    wait: (ms) => {
      clock += ms
      return Promise.resolve()
    },
    now: () => clock,
  }

  return { hands, state, submitted, clock: () => clock }
}

const mainFrame: Frame = { id: 'main', parent: null, origin: APP_ORIGIN, session: undefined }

void test('a sign-in whose tab is given to the person and closed proves nothing', async () => {
  const { hands } = makeHarness(
    [{ frame: mainFrame, view: viewOf({ password: true }) }],
    () => undefined,
  )
  let isGiven = false
  const press = (): Promise<void> => {
    isGiven = true
    return Promise.resolve()
  }
  const given = (): boolean => isGiven
  await assert.rejects(
    signIn(
      { ...hands, clickAt: press, press, isPaused: given, isGiven: given, isClosed: given },
      { origins: [APP_ORIGIN], username: '', password: 'correct horse' },
    ),
    /took control/,
  )
})

void test('post-password redirect to /mfa with code input and no getCode returns needs-code', async () => {
  const { hands } = makeHarness(
    [{ frame: mainFrame, view: viewOf({ username: true, password: true }) }],
    (step, _filled, state) => {
      if (step === 'password') {
        state.frames = [
          {
            frame: mainFrame,
            view: viewOf({ path: '/mfa', code: true, codePending: true }),
          },
        ]
      }
    },
  )

  const result = await signIn(hands, {
    origins: [APP_ORIGIN],
    username: 'user@example.test',
    password: 'secret-password',
  })
  assert.deepEqual(result, { end: 'needs-code' })
})

void test('post-password landing on /mfa with unrecognized input never returns done', async () => {
  const makeUnrecognized = () =>
    makeHarness(
      [{ frame: mainFrame, view: viewOf({ username: true, password: true }) }],
      (step, _filled, state) => {
        if (step === 'password') {
          state.frames = [{ frame: mainFrame, view: viewOf({ path: '/mfa' }) }]
        }
      },
    )

  const withoutKey = await signIn(makeUnrecognized().hands, {
    origins: [APP_ORIGIN],
    username: 'user@example.test',
    password: 'secret-password',
  })
  assert.deepEqual(withoutKey, { end: 'needs-code' })

  const withKey = await signIn(makeUnrecognized().hands, {
    origins: [APP_ORIGIN],
    username: 'user@example.test',
    password: 'secret-password',
    getCode: () => Promise.resolve('123456'),
  })
  assert.equal(withKey.end, 'refused')
})

void test('post-code with disabled codePending input or stuck on /mfa without alert returns refused, never done', async () => {
  // Case 1: code input stays disabled (code: false, codePending: true) even on a non-MFA path.
  const disabled = makeHarness(
    [{ frame: mainFrame, view: viewOf({ path: '/login', code: true, codePending: true }) }],
    (step, _filled, state) => {
      if (step === 'code') {
        state.frames = [
          { frame: mainFrame, view: viewOf({ path: '/login', code: false, codePending: true }) },
        ]
      }
    },
  )
  const disabledResult = await signIn(disabled.hands, {
    origins: [APP_ORIGIN],
    username: 'user@example.test',
    password: 'secret-password',
    getCode: () => Promise.resolve('654321'),
  })
  assert.equal(disabledResult.end, 'refused')
  assert.equal(disabledResult.codeTried, true)
  assert.match(disabledResult.reason, /not accepted/i)

  // Case 2: stays on /mfa with no visible code input and no role="alert".
  const stuckOnMfa = makeHarness(
    [{ frame: mainFrame, view: viewOf({ path: '/mfa', code: true, codePending: true }) }],
    (step, _filled, state) => {
      if (step === 'code') {
        state.frames = [
          { frame: mainFrame, view: viewOf({ path: '/mfa', code: false, codePending: false }) },
        ]
      }
    },
  )
  const stuckResult = await signIn(stuckOnMfa.hands, {
    origins: [APP_ORIGIN],
    username: 'user@example.test',
    password: 'secret-password',
    getCode: () => Promise.resolve('654321'),
  })
  assert.equal(stuckResult.end, 'refused')
  assert.equal(stuckResult.codeTried, true)
  assert.match(stuckResult.reason, /not accepted/i)
})

void test('refused sets codeTried false when password fails and true after code submission', async () => {
  const badPassword = makeHarness(
    [{ frame: mainFrame, view: viewOf({ username: true, password: true }) }],
    (step, _filled, state) => {
      if (step === 'password') {
        state.frames = [
          {
            frame: mainFrame,
            view: viewOf({ username: true, password: true, alert: 'Wrong password' }),
          },
        ]
      }
    },
  )
  const pwResult = await signIn(badPassword.hands, {
    origins: [APP_ORIGIN],
    username: 'user@example.test',
    password: 'wrong-password',
    getCode: () => Promise.resolve('123456'),
  })
  assert.equal(pwResult.end, 'refused')
  assert.equal(pwResult.codeTried, false)
  assert.equal(pwResult.onMfa, false)

  const badCode = makeHarness(
    [{ frame: mainFrame, view: viewOf({ username: true, password: true }) }],
    (step, _filled, state) => {
      if (step === 'password') {
        state.frames = [
          { frame: mainFrame, view: viewOf({ path: '/mfa', code: true, codePending: true }) },
        ]
      } else if (step === 'code') {
        state.frames = [
          {
            frame: mainFrame,
            view: viewOf({
              path: '/mfa',
              code: true,
              codePending: true,
              alert: 'Invalid code',
            }),
          },
        ]
      }
    },
  )
  const codeResult = await signIn(badCode.hands, {
    origins: [APP_ORIGIN],
    username: 'user@example.test',
    password: 'good-password',
    getCode: () => Promise.resolve('000000'),
  })
  assert.equal(codeResult.end, 'refused')
  assert.equal(codeResult.codeTried, true)
})

void test('post-password redirect to /dashboard returns done', async () => {
  const { hands } = makeHarness(
    [{ frame: mainFrame, view: viewOf({ username: true, password: true }) }],
    (step, _filled, state) => {
      if (step === 'password') {
        state.frames = [{ frame: mainFrame, view: viewOf({ path: '/dashboard' }) }]
      }
    },
  )

  const result = await signIn(hands, {
    origins: [APP_ORIGIN],
    username: 'user@example.test',
    password: 'secret-password',
  })
  assert.deepEqual(result, { end: 'done' })
})

void test('getCode receives the MFA frame origin and leaving /mfa to /dashboard returns done', async () => {
  const mfaFrame: Frame = { id: 'mfa-iframe', parent: mainFrame, origin: MFA_ORIGIN, session: 's1' }
  const seenOrigins: string[] = []
  let submittedCode = ''

  const { hands } = makeHarness(
    [{ frame: mainFrame, view: viewOf({ username: true, password: true }) }],
    (step, filled, state) => {
      if (step === 'password') {
        state.frames = [
          { frame: mainFrame, view: viewOf({ path: '/mfa' }) },
          {
            frame: mfaFrame,
            view: viewOf({ origin: MFA_ORIGIN, path: '/challenge', code: true, codePending: true }),
          },
        ]
      } else if (step === 'code') {
        submittedCode = filled.code ?? ''
        state.frames = [{ frame: mainFrame, view: viewOf({ path: '/dashboard' }) }]
      }
    },
  )

  const result = await signIn(hands, {
    origins: [APP_ORIGIN, MFA_ORIGIN],
    username: 'user@example.test',
    password: 'secret-password',
    getCode: (origin) => {
      seenOrigins.push(origin)
      return Promise.resolve('987654')
    },
  })

  assert.deepEqual(result, { end: 'done' })
  assert.deepEqual(seenOrigins, [MFA_ORIGIN])
  assert.equal(submittedCode, '987654')
})

void test('isMfaLocation matches MFA paths, compound segments, SPA hash/query, and rejects settings/non-MFA routes', () => {
  for (const location of [
    '/mfa',
    '/mfa-verify',
    '/2fa-challenge',
    '/auth/two-factor',
    '/two-factor-auth',
    '/login-2fa',
    '/verify-mfa',
    '/verify-2fa',
    '/second-factor',
    '/#/mfa',
    '/#/2fa',
    '/login?step=mfa',
    '/login?stage=2fa',
    '/login?challenge=totp',
  ]) {
    assert.equal(isMfaLocation(location), true, `expected MFA location: ${location}`)
  }

  for (const location of [
    '/settings/2fa',
    '/settings/mfa',
    '/account/2fa',
    '/profile/mfa',
    '/preferences/2fa',
    '/security/settings',
    '/security/2fa',
    '/security/two-factor',
    '/#/settings/2fa',
    '/verify/email',
    '/challenge/daily',
    '/dashboard',
    '/login?redirect=/mfa',
  ]) {
    assert.equal(isMfaLocation(location), false, `expected non-MFA location: ${location}`)
  }
})

void test('disappearing MFA iframe while main page stays on /mfa or has codePending on /login never returns done', async () => {
  const mfaFrame: Frame = { id: 'mfa-iframe', parent: mainFrame, origin: MFA_ORIGIN, session: 's1' }
  const { hands } = makeHarness(
    [
      { frame: mainFrame, view: viewOf({ path: '/mfa' }) },
      {
        frame: mfaFrame,
        view: viewOf({ origin: MFA_ORIGIN, path: '/verify-mfa', code: true, codePending: true }),
      },
    ],
    (step, _filled, state) => {
      if (step === 'code') {
        // Iframe unmounts, but main page remains on /mfa.
        state.frames = [{ frame: mainFrame, view: viewOf({ path: '/mfa' }) }]
      }
    },
  )

  const result = await signIn(hands, {
    origins: [APP_ORIGIN, MFA_ORIGIN],
    username: 'user@example.test',
    password: 'secret-password',
    getCode: () => Promise.resolve('111222'),
  })
  assert.equal(result.end, 'refused')
  assert.equal(result.codeTried, true)

  // Iframe unmounts on /login while main frame still renders a disabled/pending code field.
  const onLogin = makeHarness(
    [
      { frame: mainFrame, view: viewOf({ path: '/login' }) },
      {
        frame: mfaFrame,
        view: viewOf({ origin: MFA_ORIGIN, path: '/2fa-challenge', code: true, codePending: true }),
      },
    ],
    (step, _filled, state) => {
      if (step === 'code') {
        state.frames = [
          { frame: mainFrame, view: viewOf({ path: '/login', code: false, codePending: true }) },
        ]
      }
    },
  )

  const onLoginResult = await signIn(onLogin.hands, {
    origins: [APP_ORIGIN, MFA_ORIGIN],
    username: 'user@example.test',
    password: 'secret-password',
    getCode: () => Promise.resolve('111222'),
  })
  assert.equal(onLoginResult.end, 'refused')
  assert.equal(onLoginResult.codeTried, true)
})

void test('refused sets onMfa true on /mfa and when own-origin child MFA iframe has codePending', async () => {
  const mfaUnrecognized = makeHarness(
    [{ frame: mainFrame, view: viewOf({ username: true, password: true }) }],
    (step, _filled, state) => {
      if (step === 'password') {
        state.frames = [{ frame: mainFrame, view: viewOf({ path: '/mfa', codePending: true }) }]
      }
    },
  )
  const mfaResult = await signIn(mfaUnrecognized.hands, {
    origins: [APP_ORIGIN],
    username: 'user@example.test',
    password: 'new-password',
    getCode: () => Promise.resolve('123456'),
  })
  assert.equal(mfaResult.end, 'refused')
  assert.equal(mfaResult.codeTried, false)
  assert.equal(mfaResult.onMfa, true)

  const mfaChild: Frame = { id: 'mfa-child', parent: mainFrame, origin: APP_ORIGIN, session: 's1' }
  const childPending = makeHarness(
    [{ frame: mainFrame, view: viewOf({ username: true, password: true }) }],
    (step, _filled, state) => {
      if (step === 'password') {
        state.frames = [
          { frame: mainFrame, view: viewOf({ path: '/login', username: true }) },
          {
            frame: mfaChild,
            view: viewOf({
              origin: APP_ORIGIN,
              path: '/challenge',
              codePending: true,
              alert: 'Code verification failed',
            }),
          },
        ]
      }
    },
  )
  const childResult = await signIn(childPending.hands, {
    origins: [APP_ORIGIN],
    username: 'user@example.test',
    password: 'new-password',
    getCode: () => Promise.resolve('123456'),
  })
  assert.equal(childResult.end, 'refused')
  assert.equal(childResult.codeTried, false)
  assert.equal(childResult.onMfa, true)
  assert.equal(childResult.reason, 'Code verification failed')

  const sameFramePending = makeHarness(
    [
      { frame: mainFrame, view: viewOf({ path: '/mfa', codePending: true }) },
      {
        frame: mfaChild,
        view: viewOf({ origin: APP_ORIGIN, path: '/challenge', code: true, codePending: true }),
      },
    ],
    (step, _filled, state) => {
      if (step === 'code') {
        state.frames = [
          { frame: mainFrame, view: viewOf({ path: '/mfa', codePending: true }) },
          {
            frame: mfaChild,
            view: viewOf({
              origin: APP_ORIGIN,
              path: '/challenge',
              codePending: true,
              alert: 'Code rejected by iframe',
            }),
          },
        ]
      }
    },
  )
  const sameFrameResult = await signIn(sameFramePending.hands, {
    origins: [APP_ORIGIN],
    username: 'user@example.test',
    password: 'new-password',
    getCode: () => Promise.resolve('123456'),
  })
  assert.equal(sameFrameResult.end, 'refused')
  assert.equal(sameFrameResult.codeTried, true)
  assert.equal(sameFrameResult.onMfa, true)
  assert.equal(sameFrameResult.reason, 'Code rejected by iframe')
})
