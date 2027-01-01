import { randomUUID } from "node:crypto"
import NextAuth from "next-auth"
import CredentialsProvider from "next-auth/providers/credentials"
import Google from "next-auth/providers/google"
import { PrismaAdapter } from "@auth/prisma-adapter"
import bcrypt from "bcryptjs"
import { prisma } from "@/lib/prisma"
import { credentialVersion, endedKey, SESSION_SECONDS, versionKey } from "@/lib/credentialVersion"

// only enable Google when configured, so local/CI runs without OAuth secrets
const googleEnabled = !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET)
const DUMMY_HASH = "$2b$10$E8gu9h1g2PhgJpgBLSPRYOGW1q7Xl3Cq.VMwDkH1KbCCJTRjnfkZ."

// A failed lookup is not a sign-out. Throwing would make Auth.js delete the cookie.
const signedOut = (sid: string) => prisma.verificationToken.findUnique({ where: { token: endedKey(sid) } })
  .catch(error => { console.error('Error checking a session:', error); return null })

export const { handlers, auth, signIn, signOut } = NextAuth({
  // Auth.js uses getUser only to link a new Google account to whoever is still
  // signed in here. Finding nobody gives each Google user their own account.
  adapter: { ...PrismaAdapter(prisma), getUser: async () => null },
  // callback urls come from AUTH_URL, the frontend address; the request's host only counts without it
  trustHost: true,
  providers: [
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        username: { label: "Username", type: "text" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        const username = (credentials?.username as string)?.toLowerCase().trim()
        const password = credentials?.password as string
        if (!username || !password) return null
        // username stored in the `email` column (legacy field reused as unique id)
        const user = await prisma.user.findUnique({ where: { email: username } })
        const ok = await bcrypt.compare(password, user?.password ?? DUMMY_HASH)
        if (!ok || !user?.password) return null
        return { id: user.id, name: user.name, email: user.email, credentialVersion: credentialVersion(user.password) }
      },
    }),
    ...(googleEnabled
      ? [Google({
          clientId: process.env.GOOGLE_CLIENT_ID!,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
          // nothing calls Google after sign-in, so don't store its tokens
          account: () => ({}),
        })]
      : []),
  ],
  session: {
    strategy: "jwt",
    maxAge: SESSION_SECONDS,
  },
  // the app shows sign-in errors itself (?error= in AuthContext.jsx)
  pages: { signIn: '/', error: '/' },
  callbacks: {
    async session({ session, token }) {
      if (session.user && token.sub) {
        session.user.id = token.sub
      }
      return session
    },
    async jwt({ token, user }) {
      if (user) {
        token.sub = user.id
        token.sid = randomUUID()
        if ('credentialVersion' in user) token.credentialVersion = user.credentialVersion
        return token
      }
      if (typeof token.sid !== 'string') token.sid = randomUUID() // signed in before the next check existed
      else if (await signedOut(token.sid)) return null
      if (token.sub && typeof token.email === 'string' && !token.email.includes('@')) {
        // Username accounts use the email column. Pre-release JWTs lack a
        // version and stay valid until the first reset for their own account.
        // A failed lookup is not a reset. Throwing here makes Auth.js delete the cookie.
        const marker = await prisma.verificationToken.findUnique({
          where: { token: versionKey(token.sub) }, select: { identifier: true },
        }).catch(err => { console.error('password version check failed:', err); return null })
        if (marker && marker.identifier !== token.credentialVersion) return null
      }
      return token
    },
  },
  events: {
    // The cookie is a signed token that anyone holding a copy can keep renewing.
    // Remember its session until every copy has expired. (jti changes on renewal.)
    async signOut(message) {
      const sid = 'token' in message && message.token?.sid
      if (typeof sid !== 'string') return
      const now = Date.now()
      await prisma.verificationToken.deleteMany({ where: { identifier: 'signed-out', expires: { lt: new Date(now) } } })
      await prisma.verificationToken.createMany({
        data: { identifier: 'signed-out', token: endedKey(sid), expires: new Date(now + SESSION_SECONDS * 1000) }, skipDuplicates: true,
      })
    },
  },
})
