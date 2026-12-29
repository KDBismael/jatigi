'use client'

import { useEffect, useRef, useState } from 'react'
import type { DeliveryDriver } from '@/types/delivery-driver'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { whatsappNumber } from '@/lib/driver-phone'

export function DriverType({ internal, change }: { internal: boolean; change: (value: boolean) => void }) {
  return (
    <label className="block text-sm font-medium text-gray-800">
      Type de livreur
      <select
        className="mt-1 block w-full rounded-lg border border-gray-300 bg-white p-2.5"
        value={internal ? 'internal' : 'external'}
        onChange={(e) => change(e.target.value === 'internal')}
      >
        <option value="external">Externe · frais au livreur</option>
        <option value="internal">Interne · frais à la boutique</option>
      </select>
    </label>
  )
}

export function DriverSettings({
  driver,
  close,
  refresh,
}: {
  driver: DeliveryDriver
  close: () => void
  refresh: () => Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(driver.name)
  const [phone, setPhone] = useState(driver.phone ?? '')
  const [internal, setInternal] = useState(Boolean(driver.is_internal))
  const [access, setAccess] = useState<{ enabled: boolean; link?: string; pin?: string }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const endpoint = '/api/delivery-drivers/' + driver.id
  useEffect(() => {
    dialog.current?.showModal()
    const controller = new AbortController()
    fetch(endpoint + '/access', { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error()
        return r.json()
      })
      .then(setAccess)
      .catch(() => {
        if (!controller.signal.aborted) setError('Accès indisponible. Rouvrez la fenêtre.')
      })
    return () => controller.abort()
  }, [endpoint])

  async function submit(method: 'PATCH' | 'POST' | 'DELETE') {
    if (
      method !== 'PATCH' &&
      access?.enabled &&
      !window.confirm('Le lien et la session actuels seront désactivés. Continuer ?')
    )
      return
    setBusy(true)
    setError('')
    setCopied(false)
    try {
      const save = method === 'PATCH'
      const res = await fetch(endpoint + (save ? '' : '/access'), {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Warko-Action': 'access' },
        body: save ? JSON.stringify({ name, phone, is_internal: internal }) : undefined,
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      if (save) {
        await refresh()
        close()
      } else setAccess(data)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Réessayez.')
    } finally {
      setBusy(false)
    }
  }

  const url = access?.link ? window.location.origin + '/livreur#' + access.link : ''
  return (
    <dialog
      ref={dialog}
      onCancel={close}
      aria-label="Modifier le livreur"
      className="m-auto max-h-[90dvh] w-[94%] max-w-md rounded-2xl p-5 text-gray-900 shadow-xl backdrop:bg-slate-950/40"
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-bold">Modifier le livreur</h2>
        <button onClick={close} aria-label="Fermer" className="p-2 text-xl">
          ×
        </button>
      </div>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          void submit('PATCH')
        }}
      >
        <Input label="Nom" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        <Input label="Téléphone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <DriverType internal={internal} change={setInternal} />
        <p className="text-xs text-gray-600">
          Le nouveau type s’applique aux commandes en cours et futures. Les livraisons terminées restent
          inchangées.
        </p>
        <Button disabled={busy} type="submit">
          Enregistrer
        </Button>
      </form>
      {driver.is_active && access && (
        <section className="mt-5 space-y-3 border-t pt-4">
          <h3 className="font-semibold">Espace livreur · {access.enabled ? 'Actif' : 'Désactivé'}</h3>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={busy} onClick={() => submit('POST')}>
              {access.enabled ? 'Renouveler le lien et le PIN' : 'Activer l’accès'}
            </Button>
            {access.enabled && (
              <Button variant="ghost" disabled={busy} onClick={() => submit('DELETE')}>
                Révoquer
              </Button>
            )}
          </div>
          {url && (
            <div className="space-y-3 rounded-xl bg-indigo-50 p-4 text-sm">
              <p>
                Code PIN <strong className="text-xl tracking-widest">{access.pin}</strong>
              </p>
              <p>Communiquez le code séparément. Il ne sera plus affiché après fermeture.</p>
              <input
                readOnly
                aria-label="Lien personnel"
                className="w-full rounded border bg-white px-2 py-2"
                value={url}
                onFocus={(e) => e.target.select()}
              />
              <button
                className="mr-4 font-semibold text-indigo-800"
                onClick={() =>
                  navigator.clipboard
                    .writeText(url)
                    .then(() => setCopied(true))
                    .catch(() => setError('Copiez le lien manuellement.'))
                }
              >
                {copied ? 'Copié' : 'Copier le lien'}
              </button>
              <a
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-emerald-800"
                href={
                  'https://wa.me/' +
                  whatsappNumber(driver.phone ?? '') +
                  '?text=' +
                  encodeURIComponent('Votre espace de livraison Warko ' + url)
                }
              >
                WhatsApp
              </a>
            </div>
          )}
        </section>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {error}
        </p>
      )}
    </dialog>
  )
}
