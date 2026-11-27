variable "subscription_id" {
  description = "Azure subscription ID that will own everything created here."
  type        = string
}

variable "location" {
  description = "Azure region. The Azure for Students policy forbids the Australian regions. Allowed on this subscription: newzealandnorth, eastasia, indonesiacentral, malaysiawest, koreacentral."
  type        = string
  default     = "newzealandnorth"
}

variable "name_prefix" {
  description = "Prefix for resource names."
  type        = string
  default     = "forecastiq"
}

variable "engine_image" {
  description = "Engine image on GitHub Container Registry, with a tag, for example ghcr.io/OWNER/forecastiq-engine:main."
  type        = string
}

variable "web_image" {
  description = "Web image on GitHub Container Registry, with a tag, for example ghcr.io/OWNER/forecastiq-web:main."
  type        = string
}

variable "ghcr_username" {
  description = "GitHub user for pulling private images. Leave null when the packages are public."
  type        = string
  default     = null
}

variable "ghcr_token" {
  description = "GitHub token with read:packages, for private images. Leave null (the default) and make the packages public: a token given here is stored in the Terraform state file, which must then be treated as a secret."
  type        = string
  default     = null
  sensitive   = true
}

variable "enable_log_analytics" {
  description = "Send container logs to a Log Analytics workspace. The first 5 GB a month are free."
  type        = bool
  default     = true
}

variable "engine_cpu" {
  description = "Engine vCPU. Web plus engine must add up to a size Container Apps allows: 0.25 + 0.75 = 1.0 vCPU with 0.5Gi + 1.5Gi = 2.0Gi. Measured: a full all-brand forecast peaks near 1.3 GiB, so do not go below 1.5Gi."
  type        = number
  default     = 0.75
}

variable "demo_mode" {
  description = "true keeps the one replica (web plus engine sidecar, 1.0 vCPU and 2.0 GiB) running: no cold start, and runs survive between clicks, at roughly US$22 to US$24 a month; false scales it to zero. Turn it on for a demo, off afterwards. Either way a restart or scale-down loses runs, because they live on the replica's disk."
  type        = bool
  default     = false
}

variable "engine_memory" {
  type    = string
  default = "1.5Gi"
}

variable "web_cpu" {
  type    = number
  default = 0.25
}

variable "web_memory" {
  type    = string
  default = "0.5Gi"
}

variable "enable_aks" {
  description = "Create the AKS demo cluster. Off by default: the nodes cost money while they exist. Destroy it when the demo is over."
  type        = bool
  default     = false
}

variable "aks_node_size" {
  description = "VM size of the single system node. WARNING: this node bills every hour it exists (a D2s_v3 is on the order of US$70 a month, so the whole US$100 credit lasts only five to six weeks). Needs at least 2 vCPU and 4 GB; B-series sizes are not supported for system pools. List what your subscription may use: az vm list-skus --location <region> --size Standard_D2 --output table."
  type        = string
  default     = "Standard_D2s_v3"
}

variable "tags" {
  type = map(string)
  default = {
    project = "forecastiq"
    purpose = "portfolio-demo"
  }
}

variable "enable_budget" {
  description = "Create the subscription budget with email alerts. Turn off if Azure for Students refuses budgets (see deploy/README.md)."
  type        = bool
  default     = true
}

variable "budget_amount" {
  description = "Monthly budget in US dollars. Alerts fire at 20% and 50% of it, so 100 gives alerts at US$20 and US$50 of spend in one month. It resets each month, so it does not track the total credit left."
  type        = number
  default     = 100
}

variable "budget_alert_emails" {
  description = "Who gets the budget emails. Set it in your own terraform.tfvars (git-ignored); required when enable_budget is true."
  type        = list(string)
  default     = []
}

variable "budget_start_date" {
  description = "First day of a month, RFC 3339. Null means the first day of the current month when you plan. Azure rejects a start date in a past month."
  type        = string
  default     = null
}

variable "budget_end_date" {
  description = "When the budget stops. Null means 12 months after the start (the student credit lasts 12 months)."
  type        = string
  default     = null
}
