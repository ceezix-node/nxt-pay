<script setup>
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()

const email = ref('')
const password = ref('')
const state = ref('idle') // idle | signing-in | error

// Only follow same-site redirects ("/path"), never "//host" or full URLs.
function safeRedirect() {
  const target = String(route.query.redirect ?? '')
  return target.startsWith('/') && !target.startsWith('//') ? target : '/'
}

async function submit() {
  if (!email.value || !password.value) return
  state.value = 'signing-in'
  try {
    await session.signIn(email.value.trim(), password.value)
    router.replace(safeRedirect())
  } catch {
    state.value = 'error'
  }
}
</script>

<template>
  <section class="account-page">
    <h1 class="account-page__title">Sign in</h1>
    <p class="account-page__body">Sign in to top up your meter.</p>

    <label class="field-label" for="email">Email</label>
    <input id="email" v-model="email" class="field-input" type="email" autocomplete="email" @keyup.enter="submit" />

    <label class="field-label" for="password">Password</label>
    <input id="password" v-model="password" class="field-input" type="password" autocomplete="current-password" @keyup.enter="submit" />

    <p v-if="state === 'error'" class="account-page__error">
      We couldn't sign you in. Check your email and password and try again.
    </p>

    <RouterLink class="account-page__link" to="/account/forgot-password">Forgot your password?</RouterLink>

    <div class="account-page__spacer" />
    <button class="btn btn--primary" type="button" :disabled="!email || !password || state === 'signing-in'" @click="submit">
      {{ state === 'signing-in' ? 'Signing in…' : 'Sign in' }}
    </button>
  </section>
</template>

<style scoped lang="scss">
.account-page {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-6) var(--space-5) var(--space-5);
}
.account-page__title { font-size: var(--step-3); font-weight: 800; }
.account-page__body { color: var(--text-secondary); }
.account-page__error {
  color: var(--nxt-brick);
  background: var(--nxt-brick-soft);
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  font-size: var(--step--1);
}
.account-page__link { color: var(--text-secondary); font-size: var(--step--1); }
.account-page__spacer { flex: 1; }
.field-label { font-size: var(--step--1); color: var(--text-secondary); }
.field-input {
  font-size: var(--step-1);
  padding: var(--space-4);
  border: 1px solid var(--hairline);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  color: var(--text-primary);
  &:focus { border-color: var(--nxt-amber); }
}
.btn {
  width: 100%;
  padding: var(--space-4);
  border-radius: var(--radius-md);
  border: none;
  font-size: var(--step-1);
  font-weight: 700;
  background: var(--nxt-amber);
  color: var(--nxt-ink);
  &:disabled { background: var(--surface-sunken); color: var(--text-muted); }
}
</style>
