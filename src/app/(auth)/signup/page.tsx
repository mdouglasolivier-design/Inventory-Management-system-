"use client";

import Link from "next/link";
import Image from "next/image";
import { useState, useTransition } from "react";
import { signIn } from "next-auth/react";
import { toast } from "sonner";
import { registerPublicUser } from "@/server/auth/actions";

export default function SignupPage() {
  const [pending, start] = useTransition();
  const [form, setForm] = useState({
    name: "",
    username: "",
    password: "",
    confirmPassword: "",
  });

  function updateField(field: keyof typeof form, value: string) {
    setForm(current => ({ ...current, [field]: value }));
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    start(async () => {
      try {
        const registration = await registerPublicUser(form);
        if (!registration.success) {
          toast.error(registration.error);
          return;
        }

        const result = await signIn("credentials", {
          username: form.username.trim().toLowerCase(),
          password: form.password,
          redirect: false,
        });

        if (result?.error) {
          toast.error("Account created, but automatic sign-in failed.");
          window.location.href = "/login";
          return;
        }

        window.location.href = "/order";
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not create account.");
      }
    });
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-br from-amber-50 via-white to-orange-50 px-4">
      <div className="mb-8 text-center">
        <div className="w-20 h-20 rounded-2xl bg-white shadow-lg border border-amber-100 flex items-center justify-center mx-auto mb-4 overflow-hidden">
          <Image src="/logo.png" alt="Logo" width={64} height={64} className="object-cover" />
        </div>
        <h1 className="text-2xl font-extrabold text-gray-900 tracking-tight">Create an account</h1>
        <p className="text-sm text-gray-500 mt-1.5">Restaurant Management System</p>
      </div>

      <form onSubmit={handleSubmit} className="w-full max-w-sm bg-white rounded-2xl shadow-lg border border-gray-100 p-6 space-y-4">
        <div className="space-y-1.5">
          <label className="text-sm font-semibold text-gray-700">Full name</label>
          <input
            value={form.name}
            onChange={event => updateField("name", event.target.value)}
            className="w-full h-12 px-4 rounded-xl border border-gray-200 bg-gray-50 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
            placeholder="Enter your name"
            autoComplete="name"
            required
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-semibold text-gray-700">Username</label>
          <input
            value={form.username}
            onChange={event => updateField("username", event.target.value)}
            className="w-full h-12 px-4 rounded-xl border border-gray-200 bg-gray-50 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
            placeholder="Choose a username"
            autoComplete="username"
            minLength={3}
            required
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-semibold text-gray-700">Password</label>
          <input
            type="password"
            value={form.password}
            onChange={event => updateField("password", event.target.value)}
            className="w-full h-12 px-4 rounded-xl border border-gray-200 bg-gray-50 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
            placeholder="At least 8 characters"
            autoComplete="new-password"
            minLength={8}
            required
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-semibold text-gray-700">Confirm password</label>
          <input
            type="password"
            value={form.confirmPassword}
            onChange={event => updateField("confirmPassword", event.target.value)}
            className="w-full h-12 px-4 rounded-xl border border-gray-200 bg-gray-50 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
            placeholder="Repeat your password"
            autoComplete="new-password"
            minLength={8}
            required
          />
        </div>

        <button
          type="submit"
          disabled={pending}
          className="w-full h-12 bg-amber-500 hover:bg-amber-600 text-white rounded-xl font-bold shadow-md disabled:opacity-50"
        >
          {pending ? "Creating account..." : "Create account"}
        </button>

        <p className="text-center text-sm text-gray-500">
          Already have an account?{" "}
          <Link href="/login" className="font-semibold text-amber-600 hover:text-amber-700">
            Log in
          </Link>
        </p>
      </form>
    </div>
  );
}
