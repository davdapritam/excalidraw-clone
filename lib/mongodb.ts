import "server-only";

import { MongoClient, type Db, type Collection, ObjectId } from "mongodb";

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB ?? "deployment-board";

if (!uri) {
  throw new Error("MONGODB_URI is not set. Add it to .env.local");
}

// In development the Next.js dev server re-evaluates modules on every change,
// which would otherwise open a brand-new connection pool each time and quickly
// exhaust the Atlas connection limit. Cache the client promise on globalThis so
// it survives hot reloads. In production we just create it once per process.
declare global {
  // eslint-disable-next-line no-var
  var _mongoClientPromise: Promise<MongoClient> | undefined;
}

const clientPromise: Promise<MongoClient> =
  global._mongoClientPromise ??
  (global._mongoClientPromise = new MongoClient(uri).connect());

export async function getDb(): Promise<Db> {
  const client = await clientPromise;
  return client.db(dbName);
}

// ─── Domain types ──────────────────────────────────────────────────────────

/** A row in the existing `users` collection (we only read it). */
export type UserDoc = {
  _id: ObjectId;
  email: string;
  name?: string;
  passwordHash: string;
  role?: string;
  isActive?: boolean;
};

/** A row in our new `excalidraw_boards` collection. */
export type BoardDoc = {
  _id: ObjectId;
  userId: string;
  name: string;
  scene: unknown;
  createdAt: Date;
  updatedAt: Date;
};

export async function usersCollection(): Promise<Collection<UserDoc>> {
  const db = await getDb();
  return db.collection<UserDoc>("users");
}

let boardsIndexEnsured = false;

export async function boardsCollection(): Promise<Collection<BoardDoc>> {
  const db = await getDb();
  const col = db.collection<BoardDoc>("excalidraw_boards");
  // Make per-user listing fast; runs once per process.
  if (!boardsIndexEnsured) {
    boardsIndexEnsured = true;
    col
      .createIndex({ userId: 1, updatedAt: -1 })
      .catch((err) => console.error("Failed to create boards index", err));
  }
  return col;
}

export { ObjectId };
