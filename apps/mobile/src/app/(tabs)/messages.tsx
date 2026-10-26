import { useSession } from '../../auth/session';
import { GuestGate } from '../../auth/GuestGate';
import { InquiryList } from '../../messaging/InquiryList';

export default function MessagesScreen() {
  const signedIn = useSession((state) => state.status === 'authenticated');
  if (!signedIn) return <GuestGate feature="messages" returnTo="/messages" />;
  return <InquiryList />;
}
