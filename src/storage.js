/**
 * Firestore persistence for authenticated user measurements and preferences.
 * Never falls back to localStorage or synthetic guest IDs for saved data.
 */

import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { OperationType, auth, db, handleFirestoreError } from './firebase.js';
import { SUPPORTED_UNITS } from './geometry.js';

const MEASUREMENTS_COL = 'measurements';
const USER_PREFS_COL = 'userPrefs';

export const DEFAULT_PREFS = Object.freeze({
  unit: 'cm',
  scaleFactor: 1.0,
  haptics: true,
});

function sanitizePrefs(raw) {
  const unit = SUPPORTED_UNITS.includes(raw?.unit) ? raw.unit : DEFAULT_PREFS.unit;
  const scaleFactor =
    typeof raw?.scaleFactor === 'number' && raw.scaleFactor >= 0.9 && raw.scaleFactor <= 1.1
      ? Number(raw.scaleFactor.toFixed(3))
      : DEFAULT_PREFS.scaleFactor;
  const haptics = typeof raw?.haptics === 'boolean' ? raw.haptics : DEFAULT_PREFS.haptics;
  return { unit, scaleFactor, haptics };
}

/**
 * Subscribes to the signed-in user's preferences document.
 */
export function subscribeUserPrefs(uid, onUpdate) {
  const ref = doc(db, USER_PREFS_COL, uid);
  return onSnapshot(
    ref,
    (snap) => {
      if (snap.exists()) {
        onUpdate(sanitizePrefs(snap.data()));
      }
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, `${USER_PREFS_COL}/${uid}`);
      } catch {
        // Logged in structured format
      }
    }
  );
}

/**
 * Persists user preferences to Firestore for the signed-in user.
 */
export async function saveUserPrefs(uid, prefs) {
  const clean = sanitizePrefs(prefs);
  const path = `${USER_PREFS_COL}/${uid}`;
  try {
    await setDoc(doc(db, USER_PREFS_COL, uid), {
      uid,
      unit: clean.unit,
      scaleFactor: clean.scaleFactor,
      haptics: clean.haptics,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

/**
 * Subscribes to the signed-in user's saved AR measurements (owner-scoped query).
 */
export function subscribeMeasurements(uid, onUpdate) {
  const q = query(
    collection(db, MEASUREMENTS_COL),
    where('ownerId', '==', uid),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => {
        const data = d.data();
        const createdDate =
          data.createdAt && typeof data.createdAt.toDate === 'function'
            ? data.createdAt.toDate().toISOString()
            : new Date().toISOString();
        return {
          id: d.id,
          mode: data.mode === 'vertical' ? 'vertical' : 'free',
          isClosed: Boolean(data.isClosed),
          segmentsMeters: Array.isArray(data.segmentsMeters) ? data.segmentsMeters : [],
          totalMeters: typeof data.totalMeters === 'number' ? data.totalMeters : 0,
          areaSqMeters: typeof data.areaSqMeters === 'number' ? data.areaSqMeters : null,
          createdAt: createdDate,
        };
      });
      // Sort client-side descending by timestamp to avoid requiring a composite index
      items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      onUpdate(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, MEASUREMENTS_COL);
      } catch {
        // Logged in structured format
      }
    }
  );
}

/**
 * Saves a new measurement document owned by the currently authenticated user.
 */
export async function createMeasurement(entry) {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication required before saving measurements.');
  }

  const segments = (entry.segmentsMeters || [])
    .slice(0, 100)
    .map((v) => Math.max(0, Math.min(1000, Number(v) || 0)));

  if (segments.length === 0) {
    throw new Error('At least one measured segment is required.');
  }

  const payload = {
    ownerId: user.uid,
    mode: entry.mode === 'vertical' ? 'vertical' : 'free',
    isClosed: Boolean(entry.isClosed),
    segmentsMeters: segments,
    totalMeters: Math.max(0, Math.min(1000, Number(entry.totalMeters) || 0)),
    areaSqMeters:
      typeof entry.areaSqMeters === 'number' && Number.isFinite(entry.areaSqMeters)
        ? Math.max(0, Math.min(100000, entry.areaSqMeters))
        : null,
    createdAt: serverTimestamp(),
  };

  try {
    const ref = await addDoc(collection(db, MEASUREMENTS_COL), payload);
    return ref.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, MEASUREMENTS_COL);
  }
}

/**
 * Deletes a single measurement document by ID.
 */
export async function deleteMeasurement(id) {
  const path = `${MEASUREMENTS_COL}/${id}`;
  try {
    await deleteDoc(doc(db, MEASUREMENTS_COL, id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

/**
 * Clears all measurement documents owned by the signed-in user.
 */
export async function clearAllMeasurements(uid) {
  try {
    const q = query(
      collection(db, MEASUREMENTS_COL),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    if (snap.empty) return;
    const batch = writeBatch(db);
    for (const d of snap.docs) {
      batch.delete(d.ref);
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, MEASUREMENTS_COL);
  }
}
