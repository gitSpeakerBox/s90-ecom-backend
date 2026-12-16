import type { z } from 'zod'
import type {
  activeCouponQuerySchema,
  checkoutCouponsSchema,
  adminCouponListQuerySchema,
  adminProductListQuerySchema,
  adminUpdateUserSchema,
  bannerListQuerySchema,
  categoryListQuerySchema,
  createAddressSchema,
  createBadgeSchema,
  createBannerSchema,
  createCategorySchema,
  createCouponSchema,
  createManualOrderSchema,
  createOrderSchema,
  createProductSchema,
  firebaseSignInSchema,
  loginSchema,
  orderLineInputSchema,
  orderListQuerySchema,
  productListQuerySchema,
  productStatusUpdateSchema,
  quoteSchema,
  registerSchema,
  updateAddressSchema,
  updateBadgeSchema,
  updateBannerSchema,
  updateCategorySchema,
  updateCouponSchema,
  updateOrderPaymentSchema,
  updateOrderStatusSchema,
  updateProductSchema,
  variantAvailabilitySchema,
  imageOrderSchema,
  imageReferenceSchema,
  updateProfileSchema,
  changePasswordSchema,
  updateSettingSchema,
  userListQuerySchema,
  wishlistItemSchema,
} from '../../validation/index.js'

/**
 * Request DTOs — inferred from the Zod schemas in src/validation, so the
 * validated data and its TypeScript type can never disagree.
 * (`z.infer` = the type AFTER validation, with defaults applied.)
 */

// Products
export type CreateProductRequest = z.infer<typeof createProductSchema>
export type UpdateProductRequest = z.infer<typeof updateProductSchema>
export type ProductStatusUpdateRequest = z.infer<typeof productStatusUpdateSchema>
export type ProductListQuery = z.infer<typeof productListQuerySchema>
export type AdminProductListQuery = z.infer<typeof adminProductListQuerySchema>
export type VariantAvailabilityRequest = z.infer<typeof variantAvailabilitySchema>
export type ImageOrderRequest = z.infer<typeof imageOrderSchema>
export type ImageReferenceRequest = z.infer<typeof imageReferenceSchema>

// Categories, badges, banners
export type CreateCategoryRequest = z.infer<typeof createCategorySchema>
export type UpdateCategoryRequest = z.infer<typeof updateCategorySchema>
export type CategoryListQuery = z.infer<typeof categoryListQuerySchema>
export type CreateBadgeRequest = z.infer<typeof createBadgeSchema>
export type UpdateBadgeRequest = z.infer<typeof updateBadgeSchema>
export type CreateBannerRequest = z.infer<typeof createBannerSchema>
export type UpdateBannerRequest = z.infer<typeof updateBannerSchema>
export type BannerListQuery = z.infer<typeof bannerListQuerySchema>

// Accounts
export type RegisterRequest = z.infer<typeof registerSchema>
export type LoginRequest = z.infer<typeof loginSchema>
export type FirebaseSignInRequest = z.infer<typeof firebaseSignInSchema>
export type UpdateProfileRequest = z.infer<typeof updateProfileSchema>
export type ChangePasswordRequest = z.infer<typeof changePasswordSchema>
export type AdminUpdateUserRequest = z.infer<typeof adminUpdateUserSchema>
export type UserListQuery = z.infer<typeof userListQuerySchema>
export type CreateAddressRequest = z.infer<typeof createAddressSchema>
export type UpdateAddressRequest = z.infer<typeof updateAddressSchema>
export type WishlistItemRequest = z.infer<typeof wishlistItemSchema>

// Orders, checkout, coupons, settings
export type OrderLineInput = z.infer<typeof orderLineInputSchema>
export type CreateOrderRequest = z.infer<typeof createOrderSchema>
export type CheckoutCouponsRequest = z.infer<typeof checkoutCouponsSchema>
export type UpdateOrderPaymentRequest = z.infer<typeof updateOrderPaymentSchema>
export type CreateManualOrderRequest = z.infer<typeof createManualOrderSchema>
export type QuoteRequest = z.infer<typeof quoteSchema>
export type UpdateOrderStatusRequest = z.infer<typeof updateOrderStatusSchema>
export type OrderListQuery = z.infer<typeof orderListQuerySchema>
export type CreateCouponRequest = z.infer<typeof createCouponSchema>
export type UpdateCouponRequest = z.infer<typeof updateCouponSchema>
export type AdminCouponListQuery = z.infer<typeof adminCouponListQuerySchema>
export type ActiveCouponQuery = z.infer<typeof activeCouponQuerySchema>
export type UpdateSettingRequest = z.infer<typeof updateSettingSchema>
