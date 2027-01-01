import { createHash } from 'node:crypto'
import bcrypt from 'bcryptjs'

export const SESSION_SECONDS = 7 * 24 * 60 * 60

// A fresh bcrypt salt gives each password a new version, even when a user
// reuses a password. The JWT receives no password hash or password material.
export const credentialVersion = (hash: string) =>
  createHash('sha256').update(bcrypt.getSalt(hash)).digest('base64url')

export const versionKey = (userId: string) => 'password-session:' + userId
export const endedKey = (session: string) => 'signed-out:' + session
