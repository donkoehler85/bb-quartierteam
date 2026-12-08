-- Neue Nutzer legt die Administration an. Das Startpasswort wird einmalig angezeigt und muss beim ersten Login geändert werden.
ALTER TABLE users ADD COLUMN password_must_change boolean NOT NULL DEFAULT false;
-- Eigentümer sind Externe wie Verwalter und Beiräte; die Rolle am Objekt steht in user_property_roles.role
