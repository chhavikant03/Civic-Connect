import {
  CustomProvider,
  getToken,
  initializeAppCheck,
  ReCaptchaV3Provider,
} from 'firebase/app-check'

export const TEST_APPCHECK_TOKEN = 'civic-connect-test-app-check-token'

export const APP_CHECK_ERROR_CODES = Object.freeze({
  EMULATOR_IN_PROD: 'APP_CHECK_EMULATOR_IN_PROD',
  UNCONFIGURED: 'APP_CHECK_UNCONFIGURED',
  TOKEN_FAILED: 'APP_CHECK_TOKEN_FAILED',
})

export class AppCheckVerificationError extends Error {
  constructor(message, code, cause = undefined) {
    super(message)
    this.name = 'AppCheckVerificationError'
    this.code = code
    if (cause !== undefined) this.cause = cause
  }
}

/**
 * Inspects App Check readiness upfront so forms can warn users before multi-step input.
 */
export function getAppCheckStatus(appCheck, env = {}) {
  if (env.VITE_USE_EMULATORS === 'true') {
    if (env.PROD) {
      return {
        ready: false,
        mode: 'misconfigured',
        code: APP_CHECK_ERROR_CODES.EMULATOR_IN_PROD,
        message: 'Firebase emulator mode cannot be used in a production build.',
      }
    }
    return { ready: true, mode: 'emulator', code: null, message: null }
  }

  if (appCheck) {
    return { ready: true, mode: 'active', code: null, message: null }
  }

  if (env.PROD) {
    return {
      ready: false,
      mode: 'unconfigured',
      code: APP_CHECK_ERROR_CODES.UNCONFIGURED,
      message: 'Report security verification is not configured. Please try again later.',
    }
  }

  return { ready: true, mode: 'disabled-dev', code: null, message: null }
}

const defaultSdk = {
  CustomProvider,
  getToken,
  initializeAppCheck,
  ReCaptchaV3Provider,
}

/**
 * Initialize App Check once, immediately after the Firebase app is created.
 * Emulator mode skips production attestation; tests can use a deterministic
 * custom provider without making network requests.
 */
export function createAppCheck(app, env, sdk = defaultSdk) {
  if (env.VITE_USE_EMULATORS === 'true') return null

  const useCustomProvider = env.VITE_APPCHECK_USE_CUSTOM_PROVIDER === 'true'

  if (useCustomProvider) {
    if (env.PROD) {
      throw new Error('The App Check custom provider must never be enabled in production.')
    }

    const token = env.VITE_APPCHECK_TEST_TOKEN || TEST_APPCHECK_TOKEN
    const provider = new sdk.CustomProvider({
      getToken: async () => ({
        token,
        expireTimeMillis: Date.now() + 60 * 60 * 1000,
      }),
    })

    return sdk.initializeAppCheck(app, {
      provider,
      isTokenAutoRefreshEnabled: false,
    })
  }

  const siteKey = env.VITE_RECAPTCHA_SITE_KEY?.trim()
  if (!siteKey) return null

  // Enable Firebase's debug-token hook only when explicitly configured locally.
  if (!env.PROD && env.VITE_APPCHECK_DEBUG_TOKEN && typeof self !== 'undefined') {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN =
      env.VITE_APPCHECK_DEBUG_TOKEN === 'true'
        ? true
        : env.VITE_APPCHECK_DEBUG_TOKEN
  }

  return sdk.initializeAppCheck(app, {
    provider: new sdk.ReCaptchaV3Provider(siteKey),
    isTokenAutoRefreshEnabled: true,
  })
}

/**
 * Acquire a token before a report uploads evidence or writes Firestore data.
 * Firebase SDK requests attach the cached token automatically after setup.
 */
export async function getAppCheckToken(appCheck, env, sdk = defaultSdk, { retryDelayMs = 0 } = {}) {
  if (env.VITE_USE_EMULATORS === 'true') {
    if (env.PROD) {
      throw new AppCheckVerificationError(
        'Firebase emulator mode cannot be used in a production build.',
        APP_CHECK_ERROR_CODES.EMULATOR_IN_PROD
      )
    }
    return null
  }

  if (!appCheck) {
    if (env.PROD) {
      throw new AppCheckVerificationError(
        'Report security verification is not configured. Please try again later.',
        APP_CHECK_ERROR_CODES.UNCONFIGURED
      )
    }
    return null
  }

  let lastError = null
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result =
        attempt === 0 ? await sdk.getToken(appCheck) : await sdk.getToken(appCheck, true)
      if (!result?.token) throw new Error('App Check returned an empty token.')
      return result.token
    } catch (error) {
      lastError = error
      if (attempt === 0 && retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
      }
    }
  }

  throw new AppCheckVerificationError(
    'Security verification failed. Please retry your report submission.',
    APP_CHECK_ERROR_CODES.TOKEN_FAILED,
    lastError
  )
}
