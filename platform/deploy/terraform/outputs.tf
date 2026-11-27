output "web_url" {
  description = "Public address of the app."
  value       = "https://${azurerm_container_app.web.ingress[0].fqdn}"
}

output "engine_internal_fqdn" {
  description = "Engine address, reachable only inside the Container Apps environment."
  value       = azurerm_container_app.engine.ingress[0].fqdn
}

output "resource_group" {
  value = azurerm_resource_group.main.name
}

output "aks_cluster_name" {
  description = "Set only when enable_aks is true. Then: az aks get-credentials --resource-group <resource_group> --name <this>."
  value       = var.enable_aks ? module.aks[0].cluster_name : null
}
