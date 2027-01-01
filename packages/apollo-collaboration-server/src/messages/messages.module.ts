import fs from 'node:fs/promises'

import { Module } from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { JwtModule, type JwtModuleOptions } from '@nestjs/jwt'

import { MessagesGateway } from './messages.gateway.js'
import { MessagesService } from './messages.service.js'

interface JWTSecretConfig {
  JWT_SECRET?: string
  JWT_SECRET_FILE?: string
}

async function messagesJwtConfigFactory(
  configService: ConfigService<JWTSecretConfig, true>,
): Promise<JwtModuleOptions> {
  let jwtSecret = configService.get('JWT_SECRET', { infer: true })
  if (!jwtSecret) {
    const jwtFile = configService.get('JWT_SECRET_FILE', { infer: true })
    if (!jwtFile) {
      throw new Error('Neither JWT_SECRET nor JWT_SECRET_FILE is configured')
    }
    const jwtFileText = await fs.readFile(jwtFile, 'utf8')
    jwtSecret = jwtFileText.trim()
  }
  return { secret: jwtSecret, signOptions: { expiresIn: '1d' } }
}

@Module({
  imports: [
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: messagesJwtConfigFactory,
      inject: [ConfigService],
    }),
  ],
  providers: [MessagesGateway, MessagesService],
  exports: [MessagesGateway],
})
export class MessagesModule {}
