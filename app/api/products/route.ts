import { parseListPage } from '@/lib/table-page'
import { NextRequest, NextResponse } from 'next/server'
import { invalidRequest } from '@/lib/api-validation'
import { createClient } from '@/services/supabase/server'
import { productSchema } from '@/lib/schemas/product.schema'
import { createProduct, getProducts, getProductPage } from '@/services/product-service'
import { ProductCreationAcknowledgedError } from '@/lib/product-errors'
import { recordEvent } from '@/services/analytics-events-service'

async function getAuthContext() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, organization_id')
    .eq('id', user.id)
    .single()

  if (!profile) return null
  return { user, profile }
}

export async function GET(request?: Request) {
  try {
    const ctx = await getAuthContext()
    if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    if(ctx.profile.role==='manager')return NextResponse.json({error:'Accès refusé'},{status:403})
    const page = parseListPage(request)
    if (page && ctx.profile.role === 'admin') {
      return NextResponse.json(await getProductPage(ctx.profile.organization_id, page))
    }
    const products = await getProducts(ctx.profile.organization_id)

    if (ctx.profile.role !== 'admin') {
      const safe = products.map((product) => ({
        id: product.id,
        name: product.name,
        sale_price: product.sale_price,
        pricing_mode: product.pricing_mode,
        stock_quantity: product.stock_quantity,
        is_active: product.is_active,
        created_at: product.created_at,
        updated_at: product.updated_at,
        variants: product.variants,
        offers: product.offers,
      }))
      return NextResponse.json(safe)
    }

    return NextResponse.json(products)
  } catch (err) {
    console.error('Product catalogue read failed', err)
    return NextResponse.json({ error: 'Impossible de charger les produits. Réessayez.' }, { status: 503 })
  }
}

export async function POST(request: NextRequest) {
  const ctx = await getAuthContext()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (ctx.profile.role !== 'admin') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = await request.json()
  const parsed = productSchema.safeParse(body)
  if (!parsed.success) {
    return invalidRequest(parsed.error)
  }

  try {
    const { total_purchase, total_transport, total_packaging, stock_quantity, ...rest } = parsed.data
    const qty = stock_quantity || 1
    const purchase_cost = total_purchase / qty
    const import_cost = total_transport / qty
    const packaging_cost = total_packaging / qty

    const product = await createProduct(
      {
        ...rest,
        stock_quantity,
        purchase_cost,
        import_cost,
        import_cost_type: 'lot',
        import_cost_raw: total_transport,
        import_batch_size: stock_quantity || null,
        packaging_cost,
      },
      ctx.profile.organization_id
    )
    await recordEvent('product_created', { userId: ctx.user.id, organizationId: ctx.profile.organization_id }, { pricing_mode: rest.pricing_mode ?? 'unit' })
    return NextResponse.json(product, { status: 201 })
  } catch (err) {
    if (err instanceof ProductCreationAcknowledgedError) {
      return NextResponse.json({ created: true, id: err.productId, code: err.code, message: err.message }, { status: 202 })
    }
    console.error('Product creation failed', err)
    return NextResponse.json({ error: 'Impossible de créer le produit. Le catalogue est momentanément indisponible. Réessayez plus tard.' }, { status: 503 })
  }
}
