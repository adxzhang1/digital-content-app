"use client";

import { FirebaseError } from "firebase/app";
import {
  sendPasswordResetEmail,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import { completeSignOut } from "@/features/auth/session-history";
import { firebaseAuth } from "./firebase";

export function assertCurrentAccount(uid: string) {
  if (firebaseAuth.currentUser?.uid !== uid) {
    throw new Error("Your account changed. Sign in again.");
  }
}

export async function getCurrentIdToken(forceRefresh = false, expectedUid?: string) {
  const user = firebaseAuth.currentUser;
  if (!user) {
    throw new Error("Sign in to continue.");
  }
  if (expectedUid !== undefined) assertCurrentAccount(expectedUid);
  const token = await user.getIdToken(forceRefresh);
  // Sign-out can arrive from another tab during a Firebase token refresh.
  assertCurrentAccount(user.uid);
  return token;
}

export async function signInWithPassword(email: string, password: string) {
  await signInWithEmailAndPassword(firebaseAuth, email, password);
}

export async function createFirebaseUser(email: string, password: string) {
  await createUserWithEmailAndPassword(firebaseAuth, email, password);
}

export async function signOutCurrentUser() {
  await signOut(firebaseAuth);
  if (!firebaseAuth.currentUser) completeSignOut(window);
}

export async function requestPasswordReset(email: string) {
  try {
    await sendPasswordResetEmail(firebaseAuth, email.trim());
  } catch (error) {
    if (error instanceof FirebaseError && error.code === "auth/user-not-found") return;
    throw error;
  }
}
