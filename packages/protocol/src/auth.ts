import { z } from 'zod';

/** Account names: 3-20 letters, digits or underscores; unique without regard to case. */
export const UsernameSchema = z.string().regex(/^[A-Za-z0-9_]{3,20}$/, 'use 3-20 letters, digits or underscores');

/** Passwords: 8-128 characters. */
export const PasswordSchema = z.string().min(8, 'use at least 8 characters').max(128, 'use at most 128 characters');

/** Body of `POST /auth/register` and `POST /auth/login` (04-protocol.md). */
export const AuthRequestSchema = z.strictObject({
  username: UsernameSchema,
  password: PasswordSchema,
});
export type AuthRequest = z.infer<typeof AuthRequestSchema>;

/** Stable error codes of the auth endpoints. */
export const AuthErrorCodeSchema = z.enum([
  'bad_request',
  'bad_credentials',
  'name_taken',
  'rate_limited',
  'banned',
  'registration_closed',
]);
export type AuthErrorCode = z.infer<typeof AuthErrorCodeSchema>;

/** Logged in or registered. `token` goes into the `hello` message. */
export const AuthSuccessSchema = z.strictObject({ token: z.string().min(1) });

/** A refused login or registration, with a message to show. */
export const AuthFailureSchema = z.strictObject({
  error: AuthErrorCodeSchema,
  message: z.string(),
  /** For `rate_limited`: when to try again. */
  retryAfterMs: z.number().int().min(0).optional(),
});

/** What `POST /auth/login` and `/auth/register` answer. */
export const AuthResponseSchema = z.union([AuthSuccessSchema, AuthFailureSchema]);
export type AuthResponse = z.infer<typeof AuthResponseSchema>;
