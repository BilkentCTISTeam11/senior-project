import { Navigate, useLocation } from 'react-router';

/** `/register` on the partner host is the vendor application (2.2): one form, one address to keep in step. */
export function PartnerRegisterAlias() {
  const { search, state } = useLocation();
  return <Navigate to={{ pathname: '/register/vendor', search }} state={state} replace />;
}
