import { Router } from 'express'
import type { AuthMiddleware } from '../middleware/auth.js'
import {
  addShippingCountry,
  adminShippingSettings,
  deleteShippingCountry,
  getSetting,
  saveSetting,
  storefrontCountries,
  updateShippingCountry,
} from '../services/setting.service.js'
import { AppError } from '../utils/AppError.js'
import { countryCodeSchema } from '../validation/common.schemas.js'
import { settingKeySchema, shippingCountryInputSchema, shippingCountryUpdateSchema, updateSettingSchema } from '../validation/setting.schemas.js'

/**
 * GET /api/settings/:key — public store settings (shipping charges, currency
 * rates, countries, default option prices). Values are null until an admin saves them.
 */
export function createSettingsRouter(): Router {
  const router = Router()
  // Countries customers can choose (navbar country / currency selector, checkout): active ones only.
  router.get('/shipping/countries', async (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ data: await storefrontCountries() })
  })
  router.get('/:key', async (req, res) => {
    const key = settingKeySchema.parse(req.params.key)
    res.set('Cache-Control', 'no-store').json({ data: await getSetting(key) })
  })
  return router
}

/**
 * /api/admin/settings — Admin › Settings (behind the admin session + CSRF checks).
 * Reading needs `dashboard:read`; saving needs `settings:write` (admin role only).
 */
export function createAdminSettingsRouter(auth: AuthMiddleware): Router {
  const router = Router()
  const read = auth.requirePermission('dashboard:read')
  const write = auth.requirePermission('settings:write')

  // Shipping & Delivery form: every delivery country with its currency and charge.
  router.get('/shipping', read, async (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ data: await adminShippingSettings() })
  })

  // Add / edit / delete one delivery country (its currency, charge, delivery days, status).
  router.post('/shipping/countries', write, async (req, res) => {
    const input = shippingCountryInputSchema.parse(req.body ?? {})
    res.status(201).json({ data: await addShippingCountry(input) })
  })
  router.patch('/shipping/countries/:code', write, async (req, res) => {
    const code = countryCodeSchema.parse(req.params.code)
    const input = shippingCountryUpdateSchema.parse(req.body ?? {})
    res.json({ data: await updateShippingCountry(code, input) })
  })
  router.delete('/shipping/countries/:code', write, async (req, res) => {
    const code = countryCodeSchema.parse(req.params.code)
    res.json({ data: await deleteShippingCountry(code) })
  })

  router.get('/:key', read, async (req, res) => {
    const key = settingKeySchema.parse(req.params.key)
    res.set('Cache-Control', 'no-store').json({ data: await getSetting(key) })
  })

  // Body: { value, description? } — validated against the key's schema.
  router.put('/:key', write, async (req, res) => {
    const key = settingKeySchema.parse(req.params.key)
    const body = req.body as Record<string, unknown> | undefined
    if (!body || typeof body !== 'object') throw AppError.badRequest('Send the setting as JSON: { "value": … }.')
    const input = updateSettingSchema.parse({ ...body, key })
    await saveSetting(input.key, input.value as never, input.description)
    res.json({ data: key === 'shipping' ? await adminShippingSettings() : await getSetting(key) })
  })

  return router
}
