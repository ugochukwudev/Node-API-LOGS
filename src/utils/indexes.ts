import mongoose from 'mongoose';
import ApiLog from '../models/apilogs.model';
import JobLog from '../models/joblog.model';
import { Access, AuthLimit } from '../models/access.model';

// Define index types for better TypeScript support
type IndexKey = { [key: string]: 1 | -1 | 'text' };
type IndexConfig = { key: IndexKey; name: string };

/**
 * Creates database indexes for optimal performance
 * Call this function after connecting to MongoDB
 */
export const createIndexes = async () => {
    try {
        console.log('Creating database indexes for optimal performance...');

        // Create indexes one by one to handle conflicts gracefully
        const indexConfigs: IndexConfig[] = [
            { key: { date: -1 }, name: 'date_desc' },
            // The requests list pages newest-first by date, then id
            { key: { date: -1, _id: -1 }, name: 'date_desc_id_desc' },
            { key: { date: -1, status: 1 }, name: 'date_desc_status_asc' },
            { key: { endpoint: 1, date: -1 }, name: 'endpoint_asc_date_desc' },
            { key: { status: 1, date: -1 }, name: 'status_asc_date_desc' },
            { key: { responseTime: -1 }, name: 'response_time_desc' },
            { key: { endpoint: 'text' }, name: 'endpoint_text' },
            // Orphan-blob cleanup looks logs up by the blobs they reference
            { key: { requestBodyRef: 1 }, name: 'request_body_ref' },
            { key: { responseBodyRef: 1 }, name: 'response_body_ref' },
            { key: { headersRef: 1 }, name: 'headers_ref' },
        ];

        for (const config of indexConfigs) {
            try {
                await ApiLog.collection.createIndex(config.key, {
                    name: config.name,
                    background: true
                });
                console.log(`Created index: ${config.name}`);
            } catch (error: any) {
                if (error.code === 85 || error.codeName === 'IndexOptionsConflict') {
                    console.log(`Index ${config.name} already exists or conflicts, skipping...`);
                } else {
                    console.error(`Error creating index ${config.name}:`, error.message);
                }
            }
        }

        // Job records rely on a unique index to avoid duplicates; build it before jobs run.
        await JobLog.createIndexes().catch((error: any) => console.error('Error creating job indexes:', error.message));
        await Access.createIndexes().catch((error: any) => console.error('Error creating access log indexes:', error.message));
        await AuthLimit.createIndexes().catch((error: any) => console.error('Error creating sign-in limit indexes:', error.message));

        console.log('Database index creation completed');

        // Log current index information
        const indexes = await ApiLog.collection.indexes();
        console.log('Current indexes:', indexes.map(idx => ({ name: idx.name, key: idx.key })));

        return true;
    } catch (error) {
        console.error('Error in index creation process:', error);
        return false;
    }
};

/**
 * Checks if indexes exist and creates them if needed
 */
export const ensureIndexes = async () => {
    try {
        console.log('Checking existing indexes...');
        const indexes = await ApiLog.collection.indexes();
        const indexNames = indexes.map(idx => idx.name);

        console.log('Existing indexes:', indexNames);

        // Check if we have the essential indexes
        const hasDateIndex = indexNames.some(name => name && name.includes('date'));
        const hasStatusIndex = indexNames.some(name => name && name.includes('status'));

        if (!hasDateIndex || !hasStatusIndex) {
            console.log('Essential indexes missing, creating them...');
            await createIndexes();
        } else {
            console.log('Essential indexes already exist');
        }

        return true;
    } catch (error) {
        console.error('Error checking indexes:', error);
        // Try to create indexes anyway as fallback
        return await createIndexes();
    }
};
