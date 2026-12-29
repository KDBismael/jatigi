'use client'

import { useEffect, useState } from 'react'
import { formatCurrency } from '@/lib/utils'
import { whatsappNumber } from '@/lib/driver-phone'
import { TablePagination } from '@/components/ui/table-pagination'

type Parcel = {
  id: string
  version: string
  client: string
  phone: string | null
  location: string | null
  products: string[]
  amount: number
  date: string | null
  status: string
  delivered: string | null
}
type Summary = {
  name: string
  waiting: number
  delivered: number
  due: number
  rows: Parcel[]
  more: boolean
}
const tabs = { today: 'Aujourd’hui', pending: 'En attente', history: 'Historique' }
const actionClass =
  'min-h-12 w-full rounded-xl bg-indigo-700 px-4 font-semibold text-white disabled:opacity-50'
const dateLabel = (date: string) => date.slice(0, 10).split('-').reverse().join('/')

async function post(body: object) {
  const res = await fetch('/api/livreur', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Warko-Action': 'driver' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error((await res.json()).error)
}

export default function DriverPage() {
  const [link, setLink] = useState<string | null>(null)
  const [pin, setPin] = useState('')
  const [data, setData] = useState<Summary>()
  const [tab, setTab] = useState<keyof typeof tabs>('today')
  const [page, setPage] = useState(1)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [revision, setRevision] = useState(0)
  const [pending, setPending] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    function readLink() {
      const hash = window.location.hash.slice(1)
      setLink(hash)
      if (hash) {
        setNotice('')
        setError('')
        setData(undefined)
        setPin('')
        setPending(false)
      }
    }
    readLink()
    window.addEventListener('hashchange', readLink)
    return () => window.removeEventListener('hashchange', readLink)
  }, [])

  useEffect(() => {
    if (link !== '') return
    const controller = new AbortController()
    const { signal } = controller
    const params = new URLSearchParams({ view: tab, page: String(page) })
    if (tab === 'history' && from) params.set('from', from)
    if (tab === 'history' && to) params.set('to', to)
    fetch('/api/livreur?' + params, { signal, cache: 'no-store' })
      .then(async (res) => {
        const result = await res.json()
        if (signal.aborted) return
        if (res.status === 401) setData(undefined)
        if (!res.ok) throw new Error(result.error)
        if (page > 1 && !result.rows.length) {
          setPage(page - 1)
          return
        }
        setError('')
        setData(result)
      })
      .catch((e) => {
        if (!signal.aborted) setError(e.message)
      })
      .finally(() => {
        if (!signal.aborted) setPending(false)
      })
    return () => controller.abort()
  }, [link, tab, page, from, to, revision])

  function reload(nextPage = page) {
    setError('')
    setNotice('')
    setPending(true)
    setPage(nextPage)
    setRevision((n) => n + 1)
  }

  useEffect(() => {
    if (link !== '' || !data) return
    function refreshVisible() {
      if (document.visibilityState === 'visible') setRevision((n) => n + 1)
    }
    document.addEventListener('visibilitychange', refreshVisible)
    return () => document.removeEventListener('visibilitychange', refreshVisible)
  }, [link, data])

  async function act(action: 'login' | 'logout' | 'confirm', order?: Parcel) {
    if (busy) return
    if (
      order &&
      !window.confirm(
        'Confirmer la livraison à ' +
          order.client +
          ' ?\nMontant à encaisser · ' +
          formatCurrency(order.amount),
      )
    )
      return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await post(
        action === 'login' ? { action, link, pin } : { action, id: order?.id, version: order?.version },
      )
      if (action === 'logout') {
        setData(undefined)
        setNotice('Déconnexion réussie. Rouvrez votre lien pour vous connecter.')
      } else if (action === 'login') {
        window.history.replaceState(null, '', '/livreur')
        setPin('')
        setLink('')
        setTab('today')
        setFrom('')
        setTo('')
        reload(1)
      } else {
        reload()
        setNotice('Livraison confirmée pour ' + order?.client + '.')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Connexion interrompue. Actualisez la page.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="min-h-dvh bg-slate-50 text-slate-950">
      <div className="mx-auto max-w-xl space-y-5 px-4 pb-14 pt-6">
        <header className="flex items-center justify-between">
          <strong className="text-2xl tracking-tight text-indigo-700">Warko</strong>
          {data && (
            <button disabled={busy} className="p-2 text-sm font-medium" onClick={() => act('logout')}>
              Déconnexion
            </button>
          )}
        </header>
        {error && (
          <p role="alert" className="rounded-xl bg-red-50 p-4 text-red-800">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="rounded-xl bg-emerald-50 p-4 text-emerald-900">
            {notice}
          </p>
        )}
        {link && (
          <form
            className="space-y-5 rounded-2xl bg-white p-6 shadow-sm"
            onSubmit={(e) => {
              e.preventDefault()
              void act('login')
            }}
          >
            <h1 className="text-2xl font-bold">Mes livraisons</h1>
            <label className="block text-sm">
              Code PIN à 6 chiffres
              <input
                required
                type="password"
                inputMode="numeric"
                autoComplete="off"
                pattern="[0-9]{6}"
                maxLength={6}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                className="mt-2 w-full rounded-xl border p-3 text-center text-2xl tracking-[.45em]"
              />
            </label>
            <button className={actionClass} disabled={busy || pin.length !== 6}>
              Accéder à ma tournée
            </button>
          </form>
        )}
        {!link && !data && error && (
          <button className={actionClass} onClick={() => reload()}>
            Réessayer
          </button>
        )}
        {pending && <p role="status">Chargement des livraisons…</p>}
        {data && (
          <>
            <section className="rounded-2xl bg-indigo-950 p-5 text-white">
              <h1 className="text-xl font-semibold">Bonjour, {data.name}</h1>
              <div className="mt-5 grid grid-cols-2 gap-4">
                <div>
                  En attente<strong className="block text-2xl">{data.waiting}</strong>
                </div>
                <div>
                  Livrés ce jour<strong className="block text-2xl">{data.delivered}</strong>
                </div>
              </div>
              <div className="mt-4 border-t border-white/20 pt-4 text-sm">
                Solde à reverser à la boutique
                <strong className="block text-2xl">{formatCurrency(data.due)}</strong>
              </div>
            </section>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">Mes livraisons</h2>
              <button
                className="p-2 text-sm font-semibold text-indigo-700"
                disabled={busy}
                onClick={() => reload()}
              >
                Actualiser
              </button>
            </div>
            <nav className="flex rounded-xl bg-slate-200 p-1">
              {(Object.keys(tabs) as (keyof typeof tabs)[]).map((t) => (
                <button
                  key={t}
                  aria-pressed={tab === t}
                  className="min-h-11 flex-1 rounded-lg text-sm font-medium aria-pressed:bg-white aria-pressed:text-indigo-800 aria-pressed:shadow-sm"
                  disabled={busy}
                  onClick={() => {
                    setTab(t)
                    reload(1)
                  }}
                >
                  {tabs[t]}
                </button>
              ))}
            </nav>
            {tab === 'history' && (
              <div className="grid grid-cols-2 gap-2 text-sm">
                <label>
                  Du
                  <input
                    className="block w-full rounded-lg border bg-white p-2"
                    type="date"
                    max={to}
                    value={from}
                    onChange={(e) => {
                      setFrom(e.target.value)
                      reload(1)
                    }}
                  />
                </label>
                <label>
                  Au
                  <input
                    className="block w-full rounded-lg border bg-white p-2"
                    type="date"
                    min={from}
                    value={to}
                    onChange={(e) => {
                      setTo(e.target.value)
                      reload(1)
                    }}
                  />
                </label>
              </div>
            )}
            {!pending && !error && (
              <div className="space-y-4">
                {!data.rows.length && (
                  <p className="py-10 text-center text-slate-600">Aucun colis pour cette sélection.</p>
                )}
                {data.rows.map((o) => (
                  <article
                    className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
                    key={o.id}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-lg font-bold">{o.client}</h3>
                      <span className="text-sm text-slate-600">
                        {o.delivered
                          ? 'Livré le ' + dateLabel(o.delivered)
                          : o.date
                            ? dateLabel(o.date)
                            : 'Sans date'}
                      </span>
                    </div>
                    <p>{o.location || 'Adresse à préciser'}</p>
                    {o.phone && (
                      <div className="flex flex-wrap gap-3 text-sm font-semibold">
                        <a className="rounded-xl bg-indigo-50 p-3 text-indigo-800" href={'tel:' + o.phone}>
                          Appeler {o.phone}
                        </a>
                        <a
                          className="rounded-xl bg-emerald-50 p-3 text-emerald-800"
                          href={'https://wa.me/' + whatsappNumber(o.phone)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          WhatsApp
                        </a>
                      </div>
                    )}
                    <p className="text-sm text-slate-600">{o.products.join(' · ')}</p>
                    <p className="flex flex-wrap justify-between border-t border-slate-100 pt-3">
                      {o.status === 'delivered' ? 'Montant à la livraison' : 'À encaisser'}
                      <strong>{formatCurrency(o.amount)}</strong>
                    </p>
                    {o.status === 'postponed' && (
                      <p className="text-sm text-amber-800">Reporté · En attente de reprogrammation</p>
                    )}
                    {['confirmed', 'in_progress'].includes(o.status) && (
                      <button className={actionClass} disabled={busy} onClick={() => act('confirm', o)}>
                        Confirmer la livraison
                      </button>
                    )}
                  </article>
                ))}
                <TablePagination
                  page={page}
                  hasMore={data.more}
                  busy={busy}
                  onPage={(p) => {
                    reload(p)
                    window.scrollTo(0, 0)
                  }}
                />
              </div>
            )}
          </>
        )}
      </div>
    </main>
  )
}
