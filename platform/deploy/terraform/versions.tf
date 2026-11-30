terraform {
  required_version = ">= 1.6"

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.15"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # Remote state: see backend.tf.example. Until you copy it to backend.tf, state is a local
  # file (terraform.tfstate, git-ignored). Do not commit state: it can hold secrets.
}

provider "azurerm" {
  features {}
  subscription_id = var.subscription_id
  # Providers are registered by hand once (see deploy/README.md), because a student
  # subscription may not be allowed to register them from Terraform.
  resource_provider_registrations = "none"
}
