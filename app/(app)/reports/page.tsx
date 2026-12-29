'use client'
import { useEffect, useState } from 'react'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { formatCurrency } from '@/lib/utils'
import { abidjanToday, getReportRange, moveReportAnchor, REPORT_PERIODS, type ReportPeriod } from '@/lib/report-periods'
import type { PeriodicReport } from '@/types/pilotage'

const periodLabels:Record<ReportPeriod,string>={daily:'Journalier',weekly:'Hebdomadaire',monthly:'Mensuel',quarterly:'Trimestriel',yearly:'Annuel'}
type DetailKey='topProducts'|'sellers'|'lives'|'channels'

export default function ReportsPage(){
  const[type,setType]=useState<ReportPeriod>('monthly'),[anchor,setAnchor]=useState(abidjanToday())
  const[report,setReport]=useState<PeriodicReport|null>(null),[history,setHistory]=useState<Pick<PeriodicReport,'id'|'period_start'>[]>([])
  const[loading,setLoading]=useState(true),[error,setError]=useState(''),[regenerating,setRegenerating]=useState(false)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    fetch(`/api/reports?type=${type}&history=1`, { signal })
      .then(r => r.ok ? r.json() : [])
      .then(rows => { if (!signal.aborted) setHistory(rows) })
      .catch(() => { if (!signal.aborted) setHistory([]) })
    return () => controller.abort()
  }, [type])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    fetch(`/api/reports?type=${type}&anchor=${anchor}`, { signal })
      .then(r => {
        if (!r.ok) throw new Error('Impossible de calculer ce bilan')
        return r.json()
      })
      .then(row => { if (!signal.aborted) setReport(row) })
      .catch(e => { if (!signal.aborted) setError(e.message) })
      .finally(() => { if (!signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [type, anchor])
  function changeType(next:ReportPeriod){if(next===type && anchor===abidjanToday())return;setHistory([]);setLoading(true);setError('');setType(next);setAnchor(abidjanToday())}
  function changeAnchor(next:string){if(next===anchor)return;setLoading(true);setError('');setAnchor(next)}
  async function regenerate(){setRegenerating(true);const res=await fetch('/api/reports',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type,anchor})});if(!res.ok)setError((await res.json()).error??'Régénération impossible');else setReport(await res.json());setRegenerating(false)}
  async function excel(){if(!report)return;const XLSX=await import('xlsx'),wb=XLSX.utils.book_new(),s=report.snapshot;XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(Object.entries(s).filter(([,v])=>!Array.isArray(v)).map(([Indicateur,Valeur])=>({Indicateur,Valeur}))),'Résumé');for(const[key,label]of [['topProducts','Produits'],['sellers','Vendeurs'],['lives','Lives'],['channels','Canaux']] as const){const rows=s[key];if(Array.isArray(rows))XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(rows),label)}XLSX.writeFile(wb,`warko-bilan-${type}-${report.period_start}_${report.period_end}.xlsx`)}
  const range=getReportRange(type,anchor),canNext=moveReportAnchor(type,anchor,1)<=abidjanToday()
  return <div className="report-print @container space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-4"><div><h1 className="text-2xl font-bold text-gray-900">Bilans</h1><p className="text-sm text-gray-500">Le point global de votre entreprise, quelle que soit la période.</p></div>{report&&<div className="print:hidden flex gap-2"><Button variant="secondary" onClick={excel}>Excel</Button><Button onClick={()=>window.print()}>PDF / Imprimer</Button></div>}</div>
    <div className="print:hidden overflow-x-auto [scrollbar-width:none]"><div className="flex min-w-max gap-2">{REPORT_PERIODS.map(p=><button key={p} onClick={()=>changeType(p)} className={`min-h-11 rounded-lg border px-4 text-sm font-medium ${type===p?'border-indigo-600 bg-indigo-600 text-white':'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}>{periodLabels[p]}</button>)}</div></div>
    <Card className="print:hidden"><CardContent className="flex flex-wrap items-center justify-between gap-3 py-3"><Button variant="secondary" onClick={()=>changeAnchor(moveReportAnchor(type,anchor,-1))}>Précédent</Button><div className="text-center"><p className="font-semibold text-gray-900">{range.label}</p><p className="text-xs text-gray-500">du {range.start} au {range.end}</p></div><Button variant="secondary" disabled={!canNext} onClick={()=>changeAnchor(moveReportAnchor(type,anchor,1))}>Suivant</Button>{history.length>0&&<select aria-label="Historique" value="" onChange={e=>e.target.value&&changeAnchor(e.target.value)} className="min-h-11 rounded-lg border border-gray-300 bg-white px-3 text-sm"><option value="">Historique clôturé…</option>{history.map(h=><option key={h.id} value={h.period_start}>{getReportRange(type,h.period_start).label}</option>)}</select>}</CardContent></Card>
    {loading?<Card className="p-12 text-center text-gray-500">Calcul du bilan…</Card>:error?<Card className="p-8 text-center text-red-600">{error}</Card>:report&&<ReportContent report={report} onRegenerate={regenerate} regenerating={regenerating}/>} 
  </div>
}

function ReportContent({report,onRegenerate,regenerating}:{report:PeriodicReport;onRegenerate:()=>void;regenerating:boolean}){const s=report.snapshot;const metrics=[['revenue','Chiffre d’affaires'],['deliveryIncome','Dont revenus de livraison'],['costOfGoods','Coût des marchandises'],['stockPurchases','Achats de stock'],['expenses','Dépenses'],['estimatedProfit','Bénéfice estimé'],['averageBasket','Panier moyen']] as const;return <div className="space-y-6"><div className="flex items-center justify-between gap-3"><div><h2 className="text-xl font-bold text-gray-900">{report.label??`du ${report.period_start} au ${report.period_end}`}</h2><p className="text-xs text-gray-500">{report.generated_at?`Clôturé le ${new Date(report.generated_at).toLocaleString('fr-FR')}`:'Calculé en temps réel'}</p></div><div className="flex items-center gap-2"><span className={`rounded-full px-3 py-1 text-xs font-semibold ${report.is_closed?'bg-green-100 text-green-800':report.is_current?'bg-indigo-100 text-indigo-800':'bg-amber-100 text-amber-800'}`}>{report.is_closed?'Clôturé':report.is_current?'En cours':'Provisoire'}</span>{report.is_closed&&<Button className="print:hidden" size="sm" variant="secondary" disabled={regenerating} onClick={onRegenerate}>{regenerating?'Calcul…':'Régénérer'}</Button>}</div></div>
  <div className="grid grid-cols-1 @md:grid-cols-2 @3xl:grid-cols-3 gap-4">{metrics.map(([key,label])=><Card key={key} className="p-4"><p className="text-xs text-gray-500">{label}</p><p className={`mt-1 text-xl font-bold break-words [overflow-wrap:anywhere] ${key==='estimatedProfit'&&Number(s[key])<0?'text-red-600':'text-gray-900'}`}>{formatCurrency(Number(s[key]??0))}</p></Card>)}</div>
  <Card><CardHeader><h3 className="font-semibold text-gray-900">Activité</h3></CardHeader><CardContent className="grid grid-cols-1 @md:grid-cols-2 @3xl:grid-cols-4 gap-4"><Count label="Commandes" value={s.orders}/><Count label="Livrées" value={s.deliveredOrders}/><Count label="Annulées" value={s.cancelledOrders}/><Count label="Charges fixes" value={s.fixedExpenses} money/></CardContent></Card>
  <div className="grid lg:grid-cols-2 gap-6"><Detail title="Meilleurs produits" rows={s.topProducts} type="topProducts"/><Detail title="Performance vendeurs" rows={s.sellers} type="sellers"/><Detail title="Performance lives" rows={s.lives} type="lives"/><Detail title="Canaux" rows={s.channels} type="channels"/></div></div>}
function Count({label,value,money=false}:{label:string;value:unknown;money?:boolean}){return <div><p className="text-xs text-gray-500">{label}</p><p className="text-lg font-bold break-words [overflow-wrap:anywhere] text-gray-900">{money?formatCurrency(Number(value??0)):Number(value??0)}</p></div>}
function Detail({title,rows,type}:{title:string;rows:unknown;type:DetailKey}){const data=Array.isArray(rows)?rows as Record<string,string|number>[]:[];return <Card><CardHeader><h3 className="font-semibold text-gray-900">{title}</h3></CardHeader><CardContent>{data.length===0?<p className="py-5 text-center text-sm text-gray-500">Aucune donnée.</p>:<ol className="divide-y divide-gray-100">{data.map((row,i)=><li key={`${type}-${i}`} className="flex items-center justify-between gap-3 py-3"><div className="flex min-w-0 items-center gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-xs font-bold text-indigo-700">{i+1}</span><div className="min-w-0"><p className="truncate font-medium text-gray-900">{String(row.name??row.channel??'Sans nom')}</p><p className="text-xs text-gray-500">{Number(row.orders??row.quantity??0)} {row.quantity!==undefined?'unités':'commandes'}{row.slot?` · ${row.slot}`:''}</p></div></div><strong className="text-sm text-gray-900">{formatCurrency(Number(row.revenue??0))}</strong></li>)}</ol>}</CardContent></Card>}
