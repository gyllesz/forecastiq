locals {
  # Whether a token was given is not secret, only its value is. A condition built from a
  # sensitive variable is itself sensitive, and for_each refuses sensitive values.
  use_registry_token = nonsensitive(var.ghcr_token != null)
}

# Shared secret between the web app and the engine (header X-Engine-Key). It is generated here,
# held as a Container Apps secret on both apps, and never written into an environment value.
# It is also stored in the Terraform state file, which must stay private (local and git-ignored,
# or a private remote backend).
resource "random_password" "engine_key" {
  length  = 48
  special = false
}

resource "azurerm_resource_group" "main" {
  name     = "rg-${var.name_prefix}"
  location = var.location
  tags     = var.tags
}

resource "azurerm_log_analytics_workspace" "main" {
  count               = var.enable_log_analytics ? 1 : 0
  name                = "log-${var.name_prefix}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  sku                 = "PerGB2018"
  retention_in_days   = 30
  tags                = var.tags
}

# The Container Apps environment is the shared network and logging boundary for both apps.
resource "azurerm_container_app_environment" "main" {
  name                       = "cae-${var.name_prefix}"
  location                   = azurerm_resource_group.main.location
  resource_group_name        = azurerm_resource_group.main.name
  log_analytics_workspace_id = var.enable_log_analytics ? azurerm_log_analytics_workspace.main[0].id : null
  tags                       = var.tags
}

# Engine. The student subscription only gets an "express" Container Apps environment, where an
# app cannot be made private (no internal address between apps, no sidecars, no plain HTTP).
# So the engine has a public address and refuses every request without the shared key; the web
# app adds the key on the server side. Max 1 replica: a forecast run lives on that replica's disk.
resource "azurerm_container_app" "engine" {
  name                         = "ca-${var.name_prefix}-engine"
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.main.id
  revision_mode                = "Single"
  tags                         = var.tags

  dynamic "secret" {
    for_each = local.use_registry_token ? [1] : []
    content {
      name  = "ghcr-token"
      value = var.ghcr_token
    }
  }

  dynamic "registry" {
    for_each = local.use_registry_token ? [1] : []
    content {
      server               = "ghcr.io"
      username             = var.ghcr_username
      password_secret_name = "ghcr-token"
    }
  }

  secret {
    name  = "engine-key"
    value = random_password.engine_key.result
  }

  ingress {
    external_enabled = true
    target_port      = 8000
    transport        = "http"
    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  template {
    # Normally scale to zero when idle (no usage charge). demo_mode keeps one replica running.
    # Max 1: a forecast run lives on the disk of the replica that started it. Either way, a
    # restart or scale-down loses runs and datasets; the app then asks you to upload again.
    min_replicas = var.demo_mode ? 1 : 0
    max_replicas = 1

    container {
      name   = "engine"
      image  = var.engine_image
      cpu    = var.engine_cpu
      memory = var.engine_memory

      env {
        name        = "ENGINE_SHARED_KEY"
        secret_name = "engine-key"
      }

      liveness_probe {
        transport = "HTTP"
        path      = "/healthz"
        port      = 8000
      }
      readiness_probe {
        transport = "HTTP"
        path      = "/ready"
        port      = 8000
      }
      # Measured start at this size: 4 s. This allows 5 s x 12 = 60 s.
      startup_probe {
        transport               = "HTTP"
        path                    = "/healthz"
        port                    = 8000
        interval_seconds        = 5
        failure_count_threshold = 12
      }
    }

    http_scale_rule {
      name                = "http"
      concurrent_requests = "10"
    }
  }
}

# Web: public. It proxies the UI's calls to the engine (allowlisted paths only) and adds the key.
resource "azurerm_container_app" "web" {
  name                         = "ca-${var.name_prefix}-web"
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.main.id
  revision_mode                = "Single"
  tags                         = var.tags

  dynamic "secret" {
    for_each = local.use_registry_token ? [1] : []
    content {
      name  = "ghcr-token"
      value = var.ghcr_token
    }
  }

  dynamic "registry" {
    for_each = local.use_registry_token ? [1] : []
    content {
      server               = "ghcr.io"
      username             = var.ghcr_username
      password_secret_name = "ghcr-token"
    }
  }

  secret {
    name  = "engine-key"
    value = random_password.engine_key.result
  }

  ingress {
    external_enabled = true
    target_port      = 3000
    transport        = "http"
    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  template {
    min_replicas = 0
    max_replicas = 2

    container {
      name   = "web"
      image  = var.web_image
      cpu    = var.web_cpu
      memory = var.web_memory

      env {
        name  = "ENGINE_URL"
        value = "https://${azurerm_container_app.engine.ingress[0].fqdn}"
      }
      env {
        name  = "ENGINE_ALLOW_REMOTE"
        value = "1"
      }
      env {
        name        = "ENGINE_SHARED_KEY"
        secret_name = "engine-key"
      }

      liveness_probe {
        transport = "HTTP"
        path      = "/healthz"
        port      = 3000
      }
      readiness_probe {
        transport = "HTTP"
        path      = "/healthz"
        port      = 3000
      }
    }

    http_scale_rule {
      name                = "http"
      concurrent_requests = "30"
    }
  }
}

module "aks" {
  source = "./modules/aks"
  count  = var.enable_aks ? 1 : 0

  name_prefix         = var.name_prefix
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  node_size           = var.aks_node_size
  tags                = var.tags
}
