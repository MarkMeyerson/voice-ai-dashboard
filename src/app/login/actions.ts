'use server'

import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'

export type LoginState = { error: string } | undefined

export async function login(
  _prev: LoginState,
  formData: FormData
): Promise<LoginState> {
  const email = String(formData.get('email') ?? '')
  const password = String(formData.get('password') ?? '')

  const supabase = await createClient()
  const { error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) return { error: error.message }

  // Route by role: admins to the admin panel, clients to their pod.
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user!.id)
    .maybeSingle()

  if (profile?.role === 'admin') redirect('/admin')

  // One pod: straight in. Several (a login granted extra pods): the picker.
  const { data: pods } = await supabase.from('clients').select('slug').order('name')
  if (!pods?.length) redirect('/')
  redirect(pods.length === 1 ? `/${pods[0].slug}` : '/pods')
}
