# Email warnings before the US$100 student credit is gone.
# A budget does not stop anything: it only sends email when spend crosses a line.
# Azure checks budgets about once a day, so an alert can lag spending by up to a day.
locals {
  # First day of the current month at plan time; time_period is then ignored so later plans stay quiet.
  budget_start = coalesce(var.budget_start_date, formatdate("YYYY-MM-'01T00:00:00Z'", timestamp()))
  budget_end   = coalesce(var.budget_end_date, timeadd(local.budget_start, "8760h"))
}

resource "azurerm_consumption_budget_subscription" "credit" {
  count           = var.enable_budget ? 1 : 0
  name            = "budget-${var.name_prefix}"
  subscription_id = "/subscriptions/${var.subscription_id}"

  amount     = var.budget_amount
  time_grain = "Monthly"

  time_period {
    start_date = local.budget_start
    end_date   = local.budget_end
  }

  lifecycle {
    ignore_changes = [time_period]
    precondition {
      condition     = length(var.budget_alert_emails) > 0
      error_message = "Set budget_alert_emails (in terraform.tfvars) or set enable_budget = false."
    }
  }

  # 20% and 50% of a US$100 budget = US$20 and US$50 of actual (not forecast) spend.
  notification {
    enabled        = true
    threshold      = 20
    operator       = "GreaterThanOrEqualTo"
    threshold_type = "Actual"
    contact_emails = var.budget_alert_emails
  }

  notification {
    enabled        = true
    threshold      = 50
    operator       = "GreaterThanOrEqualTo"
    threshold_type = "Actual"
    contact_emails = var.budget_alert_emails
  }
}
