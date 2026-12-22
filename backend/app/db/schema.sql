CREATE TYPE diet_type AS ENUM ('veg', 'jain', 'eggetarian', 'nonveg');
CREATE TYPE order_status_type AS ENUM ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED');

CREATE TABLE users (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    diet diet_type NOT NULL,
    allergens TEXT[] NOT NULL DEFAULT '{}',
    city TEXT NOT NULL,
    budget NUMERIC(10, 2) NOT NULL CHECK (budget >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE api_tokens (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE restaurants (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    city TEXT NOT NULL,
    cuisine TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    lat DOUBLE PRECISION NOT NULL,
    lng DOUBLE PRECISION NOT NULL,
    rating NUMERIC(2, 1) NOT NULL,
    open_hours TEXT NOT NULL,
    is_open BOOLEAN NOT NULL,
    price_band SMALLINT NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);

CREATE TABLE dishes (
    id TEXT PRIMARY KEY,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    veg_type TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
    jain_friendly BOOLEAN NOT NULL,
    spice_level SMALLINT NOT NULL CHECK (spice_level BETWEEN 1 AND 5),
    allergens TEXT[] NOT NULL DEFAULT '{}',
    price NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
    prep_minutes INTEGER NOT NULL CHECK (prep_minutes >= 0),
    rating NUMERIC(2, 1) NOT NULL,
    UNIQUE (id, restaurant_id)
);
CREATE INDEX dishes_allergens_gin_idx ON dishes USING GIN (allergens);
CREATE INDEX dishes_restaurant_idx ON dishes (restaurant_id);

CREATE TABLE carts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (id, restaurant_id)
);

CREATE TABLE cart_items (
    cart_id BIGINT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
    restaurant_id TEXT NOT NULL,
    dish_id TEXT NOT NULL REFERENCES dishes(id),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (cart_id, dish_id),
    FOREIGN KEY (cart_id, restaurant_id) REFERENCES carts(id, restaurant_id) ON DELETE CASCADE,
    FOREIGN KEY (dish_id, restaurant_id) REFERENCES dishes(id, restaurant_id)
);

CREATE TABLE confirmation_tokens (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    cart_id BIGINT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    total NUMERIC(10, 2) NOT NULL CHECK (total >= 0),
    requires_double_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
    confirmed_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE orders (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id),
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
    status order_status_type NOT NULL DEFAULT 'PLACED',
    total NUMERIC(10, 2) NOT NULL CHECK (total >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    dish_id TEXT NOT NULL REFERENCES dishes(id),
    dish_name TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0),
    line_total NUMERIC(10, 2) NOT NULL CHECK (line_total >= 0)
);
