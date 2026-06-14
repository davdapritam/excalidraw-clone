import { NextResponse } from "next/server";

import { boardsCollection, ObjectId } from "@/lib/mongodb";
import { getSession } from "@/lib/session";

// GET /api/boards/[id] — fetch a single board including its full scene.
export async function GET(
  _req: Request,
  ctx: RouteContext<"/api/boards/[id]">
) {
  const session = await getSession();
  if (!session) return unauthorized();

  const { id } = await ctx.params;
  const oid = toObjectId(id);
  if (!oid) return notFound();

  const boards = await boardsCollection();
  const doc = await boards.findOne({ _id: oid, userId: session.userId });
  if (!doc) return notFound();

  return NextResponse.json({
    board: {
      id: doc._id.toString(),
      name: doc.name,
      scene: doc.scene,
      updatedAt: new Date(doc.updatedAt).getTime(),
      createdAt: new Date(doc.createdAt).getTime(),
    },
  });
}

// PUT /api/boards/[id] — update the scene and/or rename the board.
export async function PUT(
  request: Request,
  ctx: RouteContext<"/api/boards/[id]">
) {
  const session = await getSession();
  if (!session) return unauthorized();

  const { id } = await ctx.params;
  const oid = toObjectId(id);
  if (!oid) return notFound();

  let body: { scene?: unknown; name?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const update: Record<string, unknown> = { updatedAt: new Date() };
  if (body.scene !== undefined) update.scene = body.scene;
  if (typeof body.name === "string" && body.name.trim()) {
    update.name = body.name.trim();
  }

  const boards = await boardsCollection();
  const result = await boards.updateOne(
    { _id: oid, userId: session.userId },
    { $set: update }
  );
  if (result.matchedCount === 0) return notFound();

  return NextResponse.json({
    board: { id, updatedAt: (update.updatedAt as Date).getTime() },
  });
}

// DELETE /api/boards/[id]
export async function DELETE(
  _req: Request,
  ctx: RouteContext<"/api/boards/[id]">
) {
  const session = await getSession();
  if (!session) return unauthorized();

  const { id } = await ctx.params;
  const oid = toObjectId(id);
  if (!oid) return notFound();

  const boards = await boardsCollection();
  const result = await boards.deleteOne({ _id: oid, userId: session.userId });
  if (result.deletedCount === 0) return notFound();

  return NextResponse.json({ ok: true });
}

function toObjectId(id: string): ObjectId | null {
  return ObjectId.isValid(id) ? new ObjectId(id) : null;
}

function unauthorized() {
  return NextResponse.json({ error: "Not authenticated." }, { status: 401 });
}

function notFound() {
  return NextResponse.json({ error: "Board not found." }, { status: 404 });
}
