import { createRoot } from 'react-dom/client';
import { GiftStorefront } from './GiftStorefront.js';
import './styles.css';
import './giftcard-public.css';

const mount = document.getElementById('phub-app');
if (!mount) throw new Error('Missing mount');
createRoot(mount).render(<GiftStorefront />);
