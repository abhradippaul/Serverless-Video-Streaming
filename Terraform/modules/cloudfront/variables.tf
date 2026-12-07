variable "oac_name" {
  type        = string
  description = "The name of the CloudFront Origin Access Control."
  default     = "video-streaming-oac"
}

variable "static_bucket_regional_domain_name" {
  type        = string
  description = "The regional domain name of the S3 origin bucket."
}

variable "static_bucket_origin_id" {
  type        = string
  description = "A unique identifier for the S3 origin."
}

variable "media_bucket_regional_domain_name" {
  type        = string
  description = "The regional domain name of the S3 origin bucket."
}

variable "media_bucket_origin_id" {
  type        = string
  description = "A unique identifier for the S3 media origin."
}

variable "comment" {
  type        = string
  description = "Any comments you want to include about the CloudFront distribution."
  default     = ""
}

variable "default_root_object" {
  type        = string
  description = "The object that CloudFront returns when a user requests the root URL."
  default     = "index.html"
}

variable "price_class" {
  type        = string
  description = "The price class for the CloudFront distribution (PriceClass_All, PriceClass_200, or PriceClass_100)."
  default     = "PriceClass_100"
}

variable "acm_certificate_arn" {
  type        = string
  description = "The ARN of the AWS Certificate Manager certificate to use for HTTPS. If null, the default CloudFront certificate is used."
  default     = null
}

variable "tags" {
  type        = map(string)
  description = "Tags to apply to the CloudFront distribution."
  default     = {}
}
