"use server";

import { db } from "@/lib/db";
import { hash } from "bcryptjs";

export async function registerPublicUser(data: {
  name: string;
  username: string;
  password: string;
  confirmPassword: string;
}) {
  const name = data.name.trim();
  const username = data.username.trim().toLowerCase();

  if (!name) return { success: false, error: "Name is required." };
  if (username.length < 3) return { success: false, error: "Username must be at least 3 characters." };
  if (data.password.length < 8) return { success: false, error: "Password must be at least 8 characters." };
  if (data.password !== data.confirmPassword) return { success: false, error: "Passwords do not match." };

  try {
    let defaultRole = await db.role.findUnique({ where: { name: "Waiter" } });

    if (!defaultRole) {
      defaultRole = await db.role.findFirst({
        where: { name: { not: "Admin" } },
        orderBy: { createdAt: "asc" },
      });
    }

    if (!defaultRole) {
      defaultRole = await db.role.create({
        data: {
          name: "Waiter",
          permissions: JSON.stringify(["order.open", "order.item_add", "order.send"]),
          scopes: JSON.stringify(["order"]),
        },
      });
    }

    await db.user.create({
      data: {
        name,
        username,
        password: await hash(data.password, 12),
        roleId: defaultRole.id,
      },
    });

    return { success: true, error: null };
  } catch (error) {
    if (
      typeof error === "object"
      && error !== null
      && "code" in error
      && error.code === "P2002"
    ) {
      return { success: false, error: "That username is already taken." };
    }

    console.error("Public account registration failed:", error);
    return { success: false, error: "Could not create account. Please try again." };
  }
}
