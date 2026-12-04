// Gameweek Lab infrastructure: one Azure Static Web App on the Free plan.
// Deploy:  az deployment group create -g <resource-group> -f infra/main.bicep -p name=<app-name>

@description('Name of the Static Web App (must be unique in the resource group).')
param name string = 'gameweek-lab'

@description('Static Web Apps is available in a few regions only. The content is served globally anyway.')
@allowed([ 'westeurope', 'eastus2', 'centralus', 'westus2', 'eastasia' ])
param location string = 'westeurope'

@description('Optional custom domain, e.g. www.example.com. Create the CNAME record first, then redeploy with this set.')
param customDomain string = ''

resource site 'Microsoft.Web/staticSites@2023-12-01' = {
  name: name
  location: location
  sku: {
    name: 'Free'
    tier: 'Free'
  }
  properties: {
    // Code is pushed by GitHub Actions (or the SWA CLI) using the deployment token,
    // so no repository link is needed here.
    stagingEnvironmentPolicy: 'Enabled'
    allowConfigFileUpdates: true
  }
  tags: {
    project: 'gameweek-lab'
  }
}

// A subdomain (www) is validated through its CNAME record.
resource domain 'Microsoft.Web/staticSites/customDomains@2023-12-01' = if (!empty(customDomain)) {
  parent: site
  name: empty(customDomain) ? 'placeholder' : customDomain
  properties: {
    validationMethod: 'cname-delegation'
  }
}

output defaultHostname string = site.properties.defaultHostname
output url string = 'https://${site.properties.defaultHostname}'
output cnameTarget string = site.properties.defaultHostname
