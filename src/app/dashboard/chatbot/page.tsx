import Chatbot from '@/legacy-runtime/app/dashboard/chatbot/page';
import styles from './chatbot.module.css';

export default function ChatbotPage() {
    return <div className={`dashboard-page ${styles.chatbot}`}><Chatbot /></div>;
}
