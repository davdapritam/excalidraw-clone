import { NextResponse } from "next/server";

import { boardsCollection, type BoardDoc } from "@/lib/mongodb";
import { getSession } from "@/lib/session";

type IncomingBoard = { name?: unknown; scene?: unknown; updatedAt?: unknown };

// POST /api/boards/import — bulk-insert boards migrated from a browser's
// localStorage. Called once per browser after the user's first login.
export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Not authenticated." }, { status: 401 });
  }

  let body: { boards?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const incoming = Array.isArray(body.boards)
    ? (body.boards as IncomingBoard[])
    : [];
  if (incoming.length === 0) {
    return NextResponse.json({ boards: [] });
  }

  const now = Date.now();
  const docs = incoming.slice(0, 200).map((b, i) => {
    const updatedAt =
      typeof b.updatedAt === "number" ? new Date(b.updatedAt) : new Date(now);
    return {
      userId: session.userId,
      name:
        typeof b.name === "string" && b.name.trim()
          ? b.name.trim()
          : `Imported board ${i + 1}`,
      scene: b.scene ?? { elements: [], appState: {}, files: {} },
      createdAt: new Date(now),
      updatedAt,
    };
  }) as unknown as BoardDoc[];

  const boards = await boardsCollection();
  const result = await boards.insertMany(docs);

  const created = docs.map((d, i) => ({
    id: result.insertedIds[i].toString(),
    name: d.name,
    updatedAt: new Date(d.updatedAt).getTime(),
    createdAt: new Date(d.createdAt).getTime(),
  }));

  return NextResponse.json({ boards: created });
}
