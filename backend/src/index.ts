import { createApp } from './app'
import { config } from './config'
import { startDirectorySync } from './directory/sync'
import { logger } from './logger'

const app = createApp()

app.listen(config.port, () => {
  logger.info(
    { port: config.port, authMode: config.authMode, expiryEnabled: config.rules.expiryEnabled },
    'Träningsreturen backend listening',
  )
  if (config.directorySync) void startDirectorySync(config.directorySync)
})
