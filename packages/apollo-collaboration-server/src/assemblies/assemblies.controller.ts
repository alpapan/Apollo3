import { Assembly } from '@apollo-annotation/schemas'
import { Body, Controller, Get, Head, Param, Post } from '@nestjs/common'
import { ApiExcludeEndpoint, ApiOkResponse } from '@nestjs/swagger'

import { Role } from '../utils/role/role.enum.js'
import { Validations } from '../utils/validation/validatation.decorator.js'

import { AssembliesService } from './assemblies.service.js'
import { UpdateAssemblyChecksDto } from './dto/update-assembly-checks.dto.js'

@Validations(Role.ReadOnly)
@Controller('assemblies')
export class AssembliesController {
  constructor(private readonly assembliesService: AssembliesService) {}
  @ApiExcludeEndpoint()
  @Head('checks')
  checksHead() {
    return ''
  }

  /**
   * Set which checks run on an assembly
   *
   * AUTH CONTRACT: Requires `Role.ReadOnly`, `Role.User`, or `Role.Admin`
   * (inherited from the controller's `@Validations(Role.ReadOnly)` decorator;
   * global `JwtAuthGuard` turns missing or invalid tokens into `Role.None`,
   * which `ValidationGuard` rejects with 403). Enforces no stricter role
   * requirement and no per-assembly or group scoping. Updates the assembly's
   * `checks` list, deletes obsolete check results, and re-runs checks on every
   * feature in the assembly.
   */
  @Post('checks')
  updateChecks(@Body() updatedChecks: UpdateAssemblyChecksDto) {
    return this.assembliesService.updateChecks(
      updatedChecks._id,
      updatedChecks.checks,
    )
  }

  /** List all assemblies */
  @ApiOkResponse({ type: [Assembly] })
  @Get()
  findAll() {
    return this.assembliesService.findAll()
  }

  /** Get an assembly */
  @ApiOkResponse({ type: Assembly })
  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.assembliesService.findOne(id)
  }
}
