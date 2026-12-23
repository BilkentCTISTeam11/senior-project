/**
 * The admin console's code, loaded as one chunk the first time an `/admin` page opens (routes/admin.tsx). The
 * modular-system and calibration pages stay in their own, later chunks as before. Nothing outside the route modules may
 * import this file statically, or the console is pulled back into the entry chunk.
 */
export { AdminLayout } from '../../layouts/AdminLayout';
export { AdminAuditLogPage } from '../../pages/admin/AdminAuditLogPage';
export { AdminCategoriesPage } from '../../pages/admin/AdminCategoriesPage';
export { AdminCommissionPage } from '../../pages/admin/AdminCommissionPage';
export { AdminCustomersPage } from '../../pages/admin/AdminCustomersPage';
export { AdminExternalSuppliersPage } from '../../pages/admin/AdminExternalSuppliersPage';
export { AdminProfessionalsPage } from '../../pages/admin/AdminProfessionalsPage';
export { AdminAnalyticsPage } from '../../pages/admin/AdminAnalyticsPage';
export { AdminCostsPage } from '../../pages/admin/AdminCostsPage';
export { AdminMessageReportsPage } from '../../pages/admin/AdminMessageReportsPage';
export { AdminOverviewPage } from '../../pages/admin/AdminOverviewPage';
export { AdminPlansPage } from '../../pages/admin/AdminPlansPage';
export { AdminModelDetailPage } from '../../pages/admin/AdminModelDetailPage';
export { AdminModelsPage } from '../../pages/admin/AdminModelsPage';
export { AdminModerationPage } from '../../pages/admin/AdminModerationPage';
export { AdminPlacementPage } from '../../pages/admin/AdminPlacementPage';
export { AdminPoliciesPage } from '../../pages/admin/AdminPoliciesPage';
export { AdminQueuePage } from '../../pages/admin/AdminQueuePage';
export { AdminProductDetailPage } from '../../pages/admin/AdminProductDetailPage';
export { AdminProductsPage } from '../../pages/admin/AdminProductsPage';
export { AdminProfilePage } from '../../pages/admin/AdminProfilePage';
export { AdminProxyMeshesPage } from '../../pages/admin/AdminProxyMeshesPage';
export { AdminReplyQueuePage } from '../../pages/admin/AdminReplyQueuePage';
export { AdminReportDetailPage } from '../../pages/admin/AdminReportDetailPage';
export { AdminSettingsPage } from '../../pages/admin/AdminSettingsPage';
export { AdminShowcasePage } from '../../pages/admin/AdminShowcasePage';
export { AdminTeamPage } from '../../pages/admin/AdminTeamPage';
export { AdminVendorDetailPage } from '../../pages/admin/AdminVendorDetailPage';
export { AdminVendorReviewPage } from '../../pages/admin/AdminVendorReviewPage';
export { AdminVendorsPage } from '../../pages/admin/AdminVendorsPage';
