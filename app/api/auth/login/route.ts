import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";

import { usersCollection } from "@/lib/mongodb";
import { createSession } from "@/lib/session";

export async function POST(request: Request) {
  let body: { email?: unknown; password?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!email || !password) {
    return NextResponse.json(
      { error: "Email and password are required." },
      { status: 400 }
    );
  }

  const users = await usersCollection();
  // Emails in the collection may not be normalized — match case-insensitively.
  const user = await users.findOne({
    email: { $regex: `^${escapeRegex(email)}$`, $options: "i" },
  });

  // Generic error message either way, so we don't leak which emails exist.
  const invalid = NextResponse.json(
    { error: "Invalid email or password." },
    { status: 401 }
  );

  if (!user || !user.passwordHash) return invalid;
  if (user.isActive === false) {
    return NextResponse.json(
      { error: "This account is disabled." },
      { status: 403 }
    );
  }

  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) return invalid;

  await createSession({
    userId: user._id.toString(),
    email: user.email,
    name: user.name ?? user.email,
    role: user.role,
  });

  return NextResponse.json({
    user: {
      id: user._id.toString(),
      email: user.email,
      name: user.name ?? user.email,
      role: user.role ?? null,
    },
  });
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
