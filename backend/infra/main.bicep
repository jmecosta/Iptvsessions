// Azure deployment SKELETON for the IPTV cloud prototype.
// Not deployed. Review SKUs/costs/security before any real use.
// Deploy sketch: az deployment group create -g <rg> -f infra/main.bicep
param location string = resourceGroup().location
param appName string = 'iptv-cloud-prototype'

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: '${replace(appName, '-', '')}store'
  location: location
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: { allowBlobPublicAccess: false } // playlist snapshots stay private
}

resource plan 'Microsoft.Web/serverfarms@2023-12-01' = {
  name: '${appName}-plan'
  location: location
  sku: { name: 'B1' } // start small; scale out when testers arrive
  properties: { reserved: true } // Linux
}

resource app 'Microsoft.Web/sites@2023-12-01' = {
  name: appName
  location: location
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      linuxFxVersion: 'NODE|20-lts'
      appSettings: [
        { name: 'WEBSITE_RUN_FROM_PACKAGE', value: '1' }
        // Secrets come from Key Vault references in production, never plain text.
      ]
    }
  }
}

resource keyVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: '${appName}-kv'
  location: location
  properties: {
    sku: { family: 'A', name: 'standard' }
    tenantId: subscription().tenantId
    enableRbacAuthorization: true
  }
}

// Later additions: Azure SQL/Cosmos DB (catalogue metadata),
// Timer Function (catalogue refresh), Front Door (global delivery),
// Application Insights (logging without secrets).
output appUrl string = 'https://${app.properties.defaultHostName}'
