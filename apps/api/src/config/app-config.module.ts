import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppConfigService } from './app-config.service';
import { dotenvDisabled, envFilePaths } from './env-file';
import { validateEnv } from './env.schema';

@Global()
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // Repo-root .env is shared by api and worker; app-local .env overrides it. KEYIF_NO_DOTENV=1 reads none (env-file.ts).
      envFilePath: envFilePaths(),
      ignoreEnvFile: dotenvDisabled(),
      validate: validateEnv,
    }),
  ],
  providers: [AppConfigService],
  exports: [AppConfigService],
})
export class AppConfigModule {}
