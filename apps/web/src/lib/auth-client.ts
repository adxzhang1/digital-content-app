"use client";

import { FirebaseError } from "firebase/app";
import {
  sendPasswordResetEmail,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import { firebaseAuth } from "./firebase";

export async function getCurrentIdToken(forceRefresh = false) {
  if (!firebaseAuth?.currentUser) {
    throw new Error("Sign in to continue.");
  }

  return firebaseAuth.currentUser.getIdToken(forceRefresh);
}

export async function signInWithPassword(email: string, password: string) {
  await signInWithEmailAndPassword(firebaseAuth, email, password);
}

export async function createFirebaseUser(email: string, password: string) {
  await createUserWithEmailAndPassword(firebaseAuth, email, password);
}

export async function signOutCurrentUser() {
  await signOut(firebaseAuth);
}

export async function requestPasswordReset(email: string) {
  try {
    await sendPasswordResetEmail(firebaseAuth, email.trim());
  } catch (error) {
    if (error instanceof FirebaseError && error.code === "auth/user-not-found") return;
    throw error;
  }
}
