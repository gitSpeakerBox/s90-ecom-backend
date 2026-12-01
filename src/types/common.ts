/** Small value types shared by documents and DTOs. */

/** Text in both storefront languages. */
export interface LocalizedText {
  en: string
  ar: string
}

/** Text where the Arabic translation may still be missing. */
export interface PartialLocalizedText {
  en: string
  ar?: string
}

/** An image stored on Cloudinary (or another HTTPS image host). */
export interface ImageAsset {
  /** HTTPS delivery URL. */
  url: string
  /** Cloudinary public ID, used to transform or delete the asset. */
  publicId?: string
  alt?: Partial<LocalizedText>
  width?: number
  height?: number
}

/** Phone number as entered (calling code + national number) plus E.164 form for lookups. */
export interface PhoneNumber {
  /** e.g. "+974" */
  dialCode: string
  /** National number, digits only. */
  number: string
  /** e.g. "+97455123456" — derived; unique per user. */
  e164: string
}
