export { S45 } from './constants';
export { advisoryEvidenceOf, diffAdvisory, type AdvisoryEntry, type AdvisoryEvidence, type AdvisoryIssue, type AdvisoryReport } from './advisory';
export { geometricHosts, geometricHostsDetailed, rigidVerdict, type RigidVerdict, type SupportPiece } from './carried';
export { isFlatCovering, protectedRegionVerdict, type RegionFinding, type RegionPiece, type RegionVerdict } from './regions';
export { BED_SLUG, destinationItemsOf, doorSamplePoint, requiredCirculation, routeDestinationIds, type RequiredCirculationResult, type RouteEvidence } from './required';
export { buildRouteSpace, decideRoutes, type RouteOutcome, type RouteQuery, type RouteSpace, type RouteVerdict } from './routes';
