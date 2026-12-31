/**
 * Firebase Web SDK initialization (Auth + Named Firestore Enterprise DB)
 * with structured FirestoreErrorInfo handling and popup sign-in helpers.
 */

import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

/**
 * Surfaces structured JSON FirestoreErrorInfo on permission/runtime failures.
 */
export function handleFirestoreError(error, operationType, path) {
  const u = auth.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid ?? null,
      email: u?.email ?? null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId ?? null,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

/**
 * Normalizes 127.0.0.1 to localhost before popup sign-in (Firebase Auth
 * rejects numeric IPv4 redirect hosts).
 */
export function getStandaloneAuthUrl() {
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') {
    url.hostname = 'localhost';
  }
  return url.toString();
}

export function isEmbeddedWebview() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/**
 * Signs in with Google via popup only (never signInWithRedirect).
 * Returns `{ user, needsExternalBrowser, standaloneUrl, error }`.
 */
export async function signInWithGoogle() {
  const currentUrl = new URL(window.location.href);
  if (currentUrl.hostname === '127.0.0.1') {
    currentUrl.hostname = 'localhost';
    window.location.replace(currentUrl.toString());
    return { user: null, redirecting: true };
  }

  try {
    const provider = new GoogleAuthProvider();
    const credential = await signInWithPopup(auth, provider);
    return { user: credential.user, needsExternalBrowser: false };
  } catch (err) {
    const code = err?.code || '';
    const popupProblem =
      isEmbeddedWebview() ||
      code === 'auth/popup-blocked' ||
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/unauthorized-domain';
    return {
      user: null,
      needsExternalBrowser: popupProblem,
      standaloneUrl: getStandaloneAuthUrl(),
      error: err,
    };
  }
}

export async function signOutUser() {
  await signOut(auth);
}

export { onAuthStateChanged };
